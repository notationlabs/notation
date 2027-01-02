import * as v from "valibot";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import {
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { inConfigOrder } from "src/resources/utils/config-order";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { checkCreated, createdKey } from "src/resources/utils/finish-create";
import { finishLongCreate } from "src/resources/utils/finish-long-create";
import { isSet } from "src/resources/utils/is-set";
import { tagsOfList, type Tags } from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { tagsValue } from "src/resources/tags";
import { writeTags } from "./tags";

// What RDSDBSnapshot and RDSDBClusterSnapshot share.

type Context = ResourceOperationContext | undefined;

export type SnapshotSettings = {
  SharedAccounts?: string[];
  AllowDeletion?: boolean;
  Tags?: Tags;
};

type LiveSnapshot = {
  Status?: string;
  SnapshotCreateTime?: Date;
  TagList?: { Key?: string; Value?: string }[];
};

/** The calls of one kind of snapshot. */
export type SnapshotCalls = {
  /** The name of the class. */
  kind: string;
  /** Returns the snapshots with the name. Throws the error of AWS. */
  describe: (name: string) => Promise<LiveSnapshot[] | undefined>;
  arnOf: (live: any) => string | undefined;
  /** Returns who the snapshot is shared with, by attribute. */
  attributes: (
    name: string,
  ) => Promise<{ AttributeName?: string; AttributeValues?: string[] }[]>;
  share: (
    name: string,
    change: { ValuesToAdd?: string[]; ValuesToRemove?: string[] },
  ) => Promise<unknown>;
  delete: (name: string) => Promise<unknown>;
};

const text = v.pipe(v.string(), v.minLength(1));

const fixed = (name: string) => () =>
  `A snapshot has the data of one moment, so ${name} can't change. Set it back, or declare another snapshot with its own ID and name.`;

/** A param that only the create takes. */
export const fixedParam = (name: string) =>
  ({
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: text,
    rejectReplace: fixed(name),
  }) as const;

export const nameParam = (name: string, value: v.GenericSchema<string>) =>
  ({
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value,
    rejectReplace: fixed(name),
  }) as const;

export const snapshotSettings = {
  /**
   * The IDs of the AWS accounts that can copy and restore the snapshot. Deploy
   * removes every other account, and makes a public snapshot private.
   */
  SharedAccounts: {
    propertyType: "param",
    presence: "optional",
    default: [] as string[],
    value: v.pipe(
      v.array(
        v.pipe(
          v.string(),
          v.regex(/^\d{12}$/, "Expected an account ID of 12 digits"),
        ),
      ),
      v.maxLength(20),
      v.check(
        (accounts) => new Set(accounts).size === accounts.length,
        "Expected each account once",
      ),
    ),
  },
  /**
   * Whether deploy and destroy may delete the snapshot. Without it, they
   * refuse, because the snapshot is a backup.
   */
  AllowDeletion: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: tagsValue,
  },
  /** When the snapshot was taken, or copied, as an ISO 8601 time. */
  SnapshotCreateTime: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const;

const KINDS: Record<string, "not found" | "already exists" | "refused"> = {
  DBSnapshotNotFound: "not found",
  DBClusterSnapshotNotFound: "not found",
  DBSnapshotAlreadyExists: "already exists",
  DBClusterSnapshotAlreadyExists: "already exists",
  InvalidDBSnapshotState: "refused",
  InvalidDBClusterSnapshotState: "refused",
};

const codeOf = (error: unknown) =>
  errorMetadata(error)?.code?.replace(/Fault$/, "") ?? "";

// The blueprints have some codes without the ending `Fault` that the SDK adds,
// so the client doesn't match those.
function knownError(error: unknown) {
  const kind = KINDS[codeOf(error)];
  return kind ? { kind } : matchError(error);
}

const standard = (error: unknown) =>
  mapToStandardError(error, { known: knownError(error) });

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** `pending` is a copy from another Region that hasn't started. */
const CHANGING = ["creating", "pending", "copying", "upgrading", "sharing"];
const DELETING = ["deleting", "deleted"];

async function findSnapshot<Live extends LiveSnapshot>(
  calls: SnapshotCalls,
  name: string,
): Promise<Live | undefined> {
  try {
    const [live, ...others] = (await calls.describe(name)) ?? [];
    if (others.length > 0) {
      throw new Error(`RDS returned several snapshots named ${name}.`);
    }
    return live as Live | undefined;
  } catch (error) {
    if (knownError(error)?.kind === "not found") return undefined;
    throw standard(error);
  }
}

async function sharedAccounts(
  calls: SnapshotCalls,
  name: string,
): Promise<string[]> {
  try {
    const attributes = await calls.attributes(name);
    return (
      attributes.find(({ AttributeName }) => AttributeName === "restore")
        ?.AttributeValues ?? []
    );
  } catch (error) {
    throw standard(error);
  }
}

/** Shares the snapshot with exactly the accounts in `wanted`. */
async function share(
  calls: SnapshotCalls,
  name: string,
  wanted: string[] = [],
): Promise<void> {
  const live = await sharedAccounts(calls, name);
  const ValuesToAdd = wanted.filter((account) => !live.includes(account));
  const ValuesToRemove = live.filter((account) => !wanted.includes(account));
  if (ValuesToAdd.length + ValuesToRemove.length === 0) return;
  try {
    await calls.share(name, {
      ...(ValuesToAdd.length > 0 && { ValuesToAdd }),
      ...(ValuesToRemove.length > 0 && { ValuesToRemove }),
    });
  } catch (error) {
    throw standard(error);
  }
}

/**
 * Takes the snapshot with `send`, and shares it. The read that follows waits
 * until the snapshot is available.
 */
export async function createSnapshot(
  calls: SnapshotCalls,
  name: string,
  { SharedAccounts = [] }: SnapshotSettings,
  context: Context,
  /** `busy` is the code of the error for a database that isn't available. */
  { send, busy }: { send: () => Promise<unknown>; busy?: string },
): Promise<void> {
  if (createdKey(context) === undefined) {
    if (await findSnapshot(calls, name)) {
      throw new Error(
        `Refusing to take over an existing snapshot named ${name}. Choose another name. If a deploy that was interrupted made it, you can also delete it in RDS.`,
      );
    }
    try {
      await send();
    } catch (error) {
      const known = knownError(error);
      // Someone else made it since the check, so deploy must not take it over.
      if (known?.kind === "already exists") throw error;
      if (busy !== undefined && codeOf(error) === busy) {
        // It has no context, because this create made nothing.
        throw new ResourceOperationPendingError(
          `Waiting for the database to be available: ${messageOf(error)}`,
          { retryAfterMs: 20_000, cause: error },
        );
      }
      throw mapToStandardCreateError(error, { known });
    }
  }
  if (SharedAccounts.length === 0) return;
  await finishLongCreate(calls.kind, name, context, async (current) => {
    const live = await requireSnapshot(calls, name);
    if (CHANGING.includes(live.Status ?? "")) {
      throw waiting(`RDS to finish the snapshot ${name}`, current);
    }
    await share(calls, name, SharedAccounts);
  });
}

async function requireSnapshot<Live extends LiveSnapshot>(
  calls: SnapshotCalls,
  name: string,
): Promise<Live> {
  const live = await findSnapshot<Live>(calls, name);
  if (!live || live.Status === "deleted") {
    throw new ResourceNotFoundError(`${calls.kind} was not found`);
  }
  return live;
}

const createTime = (live: LiveSnapshot) =>
  live.SnapshotCreateTime && new Date(live.SnapshotCreateTime).toISOString();

/** Reads what can change. The params of the create are left out. */
export async function readSnapshot<Live extends LiveSnapshot>(
  calls: SnapshotCalls,
  name: string,
  context: Context,
  params: SnapshotSettings | undefined,
) {
  const live = await requireSnapshot<Live>(calls, name);
  checkState(
    `the snapshot ${name}`,
    live.Status,
    {
      changing: [...CHANGING, ...DELETING],
      failed: ["failed", "unavailable"],
    },
    context,
  );
  checkCreated(calls.kind, name);
  return {
    live,
    settings: inConfigOrder(
      {
        SharedAccounts: await sharedAccounts(calls, name),
        Tags: tagsOfList(live.TagList, "Key", "Value"),
        SnapshotCreateTime: createTime(live)!,
      },
      params,
      ["SharedAccounts"],
    ),
  };
}

/** What is wrong if another snapshot has the name now. */
function otherSnapshot(
  name: string,
  live: LiveSnapshot,
  recorded: string | undefined,
): string | undefined {
  const time = createTime(live);
  return recorded === undefined || time === undefined || recorded === time
    ? undefined
    : `The snapshot ${name} is from ${time}, but this deployment made one at ${recorded}. Someone deleted that one, and made another with its name.`;
}

export async function updateSnapshot(
  calls: SnapshotCalls,
  name: string,
  patch: SnapshotSettings,
  params: SnapshotSettings,
  recorded: string | undefined,
): Promise<void> {
  const live = await requireSnapshot(calls, name);
  // Also when only AllowDeletion changes. The read after this update records
  // the creation time, so a delete would then take the other snapshot for ours.
  const other = otherSnapshot(name, live, recorded);
  if (other) {
    throw new Error(
      `${other} Deploy changed nothing. Delete it in RDS if nobody needs it.`,
    );
  }
  if ("SharedAccounts" in patch) {
    await share(calls, name, params.SharedAccounts);
  }
  if ("Tags" in patch) {
    await writeTags(arnOf(calls, name, live), params.Tags ?? {});
  }
}

function arnOf(calls: SnapshotCalls, name: string, live: LiveSnapshot) {
  const arn = calls.arnOf(live);
  if (!arn) throw new Error(`RDS returned no ARN for the snapshot ${name}.`);
  return arn;
}

const KEEPS =
  "It is a backup, so deploy deletes it only if you allow that. Set AllowDeletion to true and deploy, then remove it.";

export const deleteSnapshot = (
  calls: SnapshotCalls,
  name: string,
  state: { AllowDeletion?: boolean; SnapshotCreateTime?: string } | undefined,
  context: Context,
): Promise<void> =>
  keepContext(context, async () => {
    const live = await findSnapshot(calls, name);
    if (!live || live.Status === "deleted") return;
    if (context?.deleting || live.Status === "deleting") {
      throw waiting(`RDS to delete the snapshot ${name}`, context, {
        deleting: true,
      });
    }
    if (state?.AllowDeletion !== true) {
      throw new ResourceDeletionRefusedError(
        `Refusing to delete the snapshot ${name}. ${KEEPS}`,
      );
    }
    const other = otherSnapshot(name, live, state.SnapshotCreateTime);
    if (other) {
      throw new ResourceDeletionRefusedError(
        `${other} Delete it in RDS if nobody needs it.`,
      );
    }
    // Deleting a snapshot while RDS copies it would end the copy.
    if (CHANGING.includes(live.Status ?? "")) {
      throw waiting(`the snapshot ${name}, which is ${live.Status}`, context);
    }
    try {
      await calls.delete(name);
    } catch (error) {
      const known = knownError(error);
      if (known?.kind === "not found") return;
      if (known?.kind === "refused") {
        throw new ResourceDeletionRefusedError(
          `RDS refused to delete the snapshot ${name}: ${messageOf(error)}`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
    throw waiting(`RDS to delete the snapshot ${name}`, context, {
      deleting: true,
    });
  });

/** Refuses a change that would lose the backup. */
export function rejectSnapshotChange(
  previous: SnapshotSettings,
  desired: SnapshotSettings | undefined,
  { replace }: { replace: boolean },
): string | undefined {
  if (replace) {
    return "Replacing this snapshot would delete the backup, and the new one would have the data of today.";
  }
  return !desired && previous.AllowDeletion !== true
    ? `This snapshot is no longer in your code. ${KEEPS}`
    : undefined;
}

/** Checks that the config says either what to back up or what to copy. */
export function assertSource(
  config: object,
  database: string,
  source: string,
  ofCopy: string[],
): void {
  const copies = isSet(config, source);
  if (copies === isSet(config, database)) {
    throw new Error(
      `Set either ${database} to take a snapshot, or ${source} to copy one.`,
    );
  }
  const extra = copies ? [] : ofCopy.filter((name) => isSet(config, name));
  if (extra.length > 0) {
    throw new Error(
      `${extra.join(" and ")} only work with ${source}. A new snapshot has the settings of its database.`,
    );
  }
}
