import {
  ResourceDeletionRefusedError,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import * as v from "valibot";
import { checkState, waiting } from "src/resources/utils/wait";
import { databaseName } from "./names";

// What the databases of RDS, Neptune and Redshift Serverless share.

type Params = Record<string, unknown>;

const CHANGING = [
  "backtracking",
  "configuring-enhanced-monitoring",
  "configuring-iam-database-auth",
  "configuring-log-exports",
  "converting-to-vpc",
  "creating",
  "delete-precheck",
  "deleting",
  "failing-over",
  "maintenance",
  "migrating",
  "modifying",
  "moving-to-vpc",
  "preparing-data-migration",
  "promoting",
  "rebooting",
  "renaming",
  "resetting-master-credentials",
  "starting",
  "stopping",
  "storage-config-upgrade",
  "update-iam-db-auth",
  "upgrading",
];

const FAILED = [
  "cloning-failed",
  "failed",
  "inaccessible-encryption-credentials",
  "inaccessible-encryption-credentials-recoverable",
  "incompatible-create",
  "incompatible-network",
  "incompatible-parameters",
  "incompatible-restore",
  "insufficient-capacity",
  "migration-failed",
  "restore-error",
  "upgrade-failed",
];

/**
 * Throws the error that makes deploy wait while a database is changing, and an
 * error that stops deploy when it failed. A database that is backed up, that
 * optimizes its storage or that is stopped can be read.
 */
export function settled(
  kind: string,
  status: string | undefined,
  context: ResourceOperationContext | undefined,
): void {
  checkState(kind, status, { changing: CHANGING, failed: FAILED }, context);
}

/** Throws the error that makes deploy wait before it can delete a database. */
export function deletable(
  kind: string,
  status: string | undefined,
  context: ResourceOperationContext | undefined,
): void {
  checkState(kind, status, { changing: CHANGING, failed: [] }, context);
}

export const deletionFields = {
  /**
   * The name of the snapshot that AWS takes before it deletes the database.
   * Set this or `SkipFinalSnapshot`. No snapshot may have the name yet.
   */
  FinalDBSnapshotIdentifier: {
    propertyType: "param",
    presence: "optional",
    value: databaseName(255),
  },
  /** Set to `true` to lose the data when the database is deleted. */
  SkipFinalSnapshot: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Whether the database refuses to be deleted. */
  DeletionProtection: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
} as const;

export type DeletionParams = {
  FinalDBSnapshotIdentifier?: string;
  SkipFinalSnapshot?: boolean;
  DeletionProtection?: boolean;
};

/**
 * Returns whether `config` sets `name`, without reading the value. At plan, a
 * read of a value that isn't known yet makes all params unknown. A read of a
 * credential always throws.
 */
export function isSet(config: object, name: string): boolean {
  const property = Object.getOwnPropertyDescriptor(config, name);
  return Boolean(property && (property.get || property.value !== undefined));
}

export function assertDeletion(kind: string, config: object): void {
  const skips = (config as DeletionParams).SkipFinalSnapshot === true;
  if (skips === isSet(config, "FinalDBSnapshotIdentifier")) {
    throw new Error(
      `Set either FinalDBSnapshotIdentifier to the name of the snapshot to take before the ${kind} is deleted, or SkipFinalSnapshot to true to lose its data.`,
    );
  }
  if (!isSet(config, "DeletionProtection")) {
    throw new Error(
      `Set DeletionProtection of the ${kind} to true, or to false if it may be deleted.`,
    );
  }
}

export function assertTogether(
  config: object,
  names: string[],
  needs: string,
  isOn: (value: unknown) => boolean,
): void {
  const given = names.find((name) => isSet(config, name));
  if (given && !isOn((config as Params)[needs])) {
    throw new Error(`${given} needs ${needs}.`);
  }
}

export function assertUnset(
  config: object,
  names: string[],
  reason: string,
): void {
  const given = names.filter((name) => isSet(config, name));
  if (given.length > 0) {
    throw new Error(`Leave out ${given.join(", ")}. ${reason}`);
  }
}

export function assertSet(
  config: object,
  names: string[],
  subject: string,
): void {
  const missing = names.filter((name) => !isSet(config, name));
  if (missing.length > 0) {
    throw new Error(`${subject} needs ${missing.join(", ")}.`);
  }
}

/** What a delete of a database with these params loses. */
export function lostData(
  params: DeletionParams,
  automatedBackups: boolean,
): string {
  const snapshot = params.FinalDBSnapshotIdentifier
    ? `after the final snapshot ${params.FinalDBSnapshotIdentifier}`
    : "without a final snapshot";
  return automatedBackups
    ? `data (${snapshot}) and automated backups`
    : `data (${snapshot})`;
}

/** The message for a param that only a new database can have. */
export const fixed = (name: string) => () =>
  `AWS can't change ${name} of a database, and a replacement would lose its data. Keep the value. To change it, declare a database with another ID and name, and move the data to it.`;

/** The message for a replacement that the user asks for. */
export const replacement = (kind: string) =>
  `Replacing this ${kind} would delete it and its data first. Declare another one with its own ID and name, move the data to it, then remove this one.`;

/**
 * Checks a change that the params of a database don't show by themselves.
 * `resets` has the params that config can stop setting.
 */
export function rejectDatabaseChange(
  kind: string,
  previous: object,
  desired: object | undefined,
  resets: readonly string[],
  hints: Record<string, string> = {},
): string | undefined {
  const before = previous as Params & DeletionParams;
  if (!desired) {
    return before.DeletionProtection
      ? `The ${kind} has DeletionProtection. Set it to false and deploy before you remove the ${kind} from your code.`
      : undefined;
  }
  const after = desired as Params;
  const dropped = Object.keys(before).find(
    (name) =>
      before[name] !== undefined &&
      after[name] === undefined &&
      !resets.includes(name),
  );
  if (dropped) {
    return `The ${kind} would keep the value of ${dropped}, because AWS doesn't say how to return it to its default. ${hints[dropped] ?? "Set it to another value instead."}`;
  }
  return undefined;
}

/** The changes to the log exports, or undefined when they are as wanted. */
export function logExportRequest(live: string[] = [], wanted: string[]) {
  const EnableLogTypes = wanted.filter((type) => !live.includes(type));
  const DisableLogTypes = live.filter((type) => !wanted.includes(type));
  return EnableLogTypes.length + DisableLogTypes.length === 0
    ? undefined
    : { EnableLogTypes, DisableLogTypes };
}

/** When one of `changes` changes, `sends` are sent with it if they are set. */
export type Together = { changes: readonly string[]; sends: readonly string[] };

/** Params that AWS checks as one. */
export const asOne = (names: readonly string[]): Together => ({
  changes: names,
  sends: names,
});

/** Returns the params of `names` that an update has to send. */
export function changedParams(
  patch: object,
  params: object,
  names: readonly string[],
  together: readonly Together[] = [],
): Params {
  const changes = (name: string) => (patch as Params)[name] !== undefined;
  const sent = names.filter(
    (name) =>
      changes(name) ||
      together.some(
        (group) => group.sends.includes(name) && group.changes.some(changes),
      ),
  );
  return Object.fromEntries(
    sent.flatMap((name) => {
      const value = (patch as Params)[name] ?? (params as Params)[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

/** How many reads of a settled database can lack a change before deploy fails. */
const SETTLED_READS = 10;

/**
 * Throws the error that makes deploy wait until the reads of a database have
 * the changes. The status can be `available` before a change starts, and also
 * after AWS gave up a change, so the values decide.
 */
export function assertApplied(
  kind: string,
  waitsFor: string[],
  context: ResourceOperationContext | undefined,
): void {
  if (waitsFor.length === 0) return;
  const reads =
    typeof context?.settledReads === "number" ? context.settledReads : 0;
  if (reads >= SETTLED_READS) {
    throw new Error(
      `AWS accepted the change of ${waitsFor.join(", ")}, but the ${kind} still doesn't have it. AWS may have cancelled or undone the change. Check the events of the ${kind} in AWS, and deploy again.`,
    );
  }
  throw waiting(`the change of ${waitsFor.join(", ")}`, context, {
    settledReads: reads + 1,
  });
}

/** The names in `sent` whose value in `read` isn't the wanted one yet. */
export const notApplied = (
  sent: string[],
  wanted: object,
  read: object,
): string[] =>
  sent.filter((name) => {
    const value = (wanted as Params)[name];
    return (
      value !== undefined &&
      Object.hasOwn(read, name) &&
      !sameValue((read as Params)[name], value)
    );
  });

export const withoutUndefined = <T extends object>(params: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(params).filter(([, value]) => value !== undefined),
  ) as Partial<T>;

/** Returns `read` without the params that config doesn't set. */
export function onlyManaged<T extends object>(
  read: T,
  params: object | undefined,
  always: readonly string[] = [],
): Partial<T> {
  return Object.fromEntries(
    Object.entries(read).filter(
      ([name, value]) =>
        value !== undefined &&
        (!params ||
          always.includes(name) ||
          (params as Params)[name] !== undefined),
    ),
  ) as Partial<T>;
}

/**
 * Returns `wanted` if the live version satisfies it: it is `wanted`, a more
 * exact form of it, or a later version of the same major version. AWS upgrades
 * minor versions by itself, and can't go back.
 */
export function readVersion(live: string, wanted: unknown): string {
  if (typeof wanted !== "string") return live;
  if (live === wanted || live.startsWith(`${wanted}.`)) return wanted;
  const line = majorVersion(wanted);
  if (line !== majorVersion(live)) return live;
  return comparePatch(live.slice(line.length), wanted.slice(line.length)) > 0
    ? wanted
    : live;
}

/** Such as `16`, `8.0` or `8.0.mysql_aurora.3`. */
function majorVersion(version: string): string {
  return (
    /^\d+\.\d+\.mysql_aurora\.\d+/.exec(version)?.[0] ??
    /^\d{2,}/.exec(version)?.[0] ??
    /^\d+\.\d+/.exec(version)?.[0] ??
    version
  );
}

function comparePatch(a: string, b: string): number {
  const [left, right] = [a, b].map((text) =>
    (text.match(/\d+/g) ?? []).map(Number),
  ) as [number[], number[]];
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

const notOurs = (kind: string, name: string, live: string, recorded: string) =>
  `The ${kind} ${name} isn't the one that Notation created, because its resource ID is ${live} and not ${recorded}.`;

/**
 * Throws if someone created another database with the name. An update of it
 * would record its ID, and a later delete would then lose its data.
 */
export function assertSameDatabase(
  kind: string,
  name: string,
  live: string,
  recorded: string | undefined,
): void {
  if (recorded === undefined || recorded === live) return;
  throw new Error(
    `${notOurs(kind, name, live, recorded)} Nothing was changed. Rename it in AWS, or delete it if nobody needs its data. The next deploy then creates a new one.`,
  );
}

/**
 * Throws unless a database may be deleted. Checks the live database, because
 * someone can have protected it, or created another with its name.
 */
export function assertDeletable(
  kind: string,
  name: string,
  live: { protected: boolean | undefined; id: string },
  recorded: DeletionParams & { id?: string },
): void {
  if (recorded.id !== undefined && recorded.id !== live.id) {
    throw new ResourceDeletionRefusedError(
      `${notOurs(kind, name, live.id, recorded.id)} Delete it in AWS if nobody needs its data.`,
    );
  }
  if (live.protected) {
    throw new ResourceDeletionRefusedError(
      `The ${kind} ${name} has deletion protection. Set DeletionProtection to false and deploy, and then delete it. If the ${kind} failed, deploy can't change it, so turn the protection off in AWS.`,
    );
  }
}

/** The fields of a delete request that decide which copies of the data stay. */
export function finalSnapshot(kind: string, recorded: DeletionParams) {
  const { FinalDBSnapshotIdentifier, SkipFinalSnapshot } = recorded;
  if (FinalDBSnapshotIdentifier) {
    return { SkipFinalSnapshot: false, FinalDBSnapshotIdentifier };
  }
  if (SkipFinalSnapshot === true) return { SkipFinalSnapshot };
  throw new ResourceDeletionRefusedError(
    `Notation doesn't know whether the data of the ${kind} may be lost. Set FinalDBSnapshotIdentifier or SkipFinalSnapshot and deploy, and then delete it.`,
  );
}

export const databaseExists = (kind: string, name: string, cause?: unknown) =>
  new Error(
    `A ${kind} named ${name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the ${kind}. Check it in AWS, and check its data before you delete it. Or choose another name.`,
    { cause },
  );
