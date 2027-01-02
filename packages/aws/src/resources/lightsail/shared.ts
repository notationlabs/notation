import * as v from "valibot";
import {
  ResourceDeletionRefusedError,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { change, orMissing, readOrMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { tagsOfList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { lightsailClient } from "./client";

export type Context = ResourceOperationContext | undefined;

export const nameValue = v.pipe(
  v.string(),
  v.regex(
    /^\w[\w-]*\w$/,
    "Expected at least 2 letters, digits, hyphens and underscores, without a hyphen at the start or the end",
  ),
);

export const text = v.pipe(v.string(), v.minLength(1));

export const optional = {
  propertyType: "param",
  presence: "optional",
} as const;
export const required = {
  propertyType: "param",
  presence: "required",
} as const;
export const output = {
  propertyType: "computed",
  presence: "optional",
  value: v.string(),
} as const;

/** Returns what a read says about a setting that Lightsail doesn't have. */
export const orNull = <T>(value: T | undefined): T => (value ?? null) as T;

/** Returns undefined if Lightsail has no resource with the name. */
export const findNamed = <T>(
  what: string,
  read: () => Promise<T>,
): Promise<T | undefined> => orMissing(readOrMissing(what, read));

/**
 * Throws if an answer lists an operation that has already failed. Lightsail
 * answers before an operation ends, so the others need a read.
 */
function checkOperations(answer: object, doing: string): void {
  const { operation, operations = [] } = answer as {
    operation?: Record<string, unknown>;
    operations?: Record<string, unknown>[];
  };
  const failed = [...operations, operation].find(
    (entry) => entry?.status === "Failed",
  );
  if (!failed) return;
  const reason = [failed.errorCode, failed.errorDetails].filter(Boolean);
  throw new Error(
    `Lightsail couldn't ${doing}. ${reason.join(": ") || "It gave no reason."}`,
  );
}

/** Makes a call that starts operations, and throws if one has failed. */
export async function send(
  doing: string,
  call: () => Promise<object>,
): Promise<void> {
  checkOperations(await change(call), doing);
}

/** Makes the create call, unless Lightsail has a resource with the name. */
export async function createNamed<T extends object>(
  what: string,
  find: () => Promise<unknown>,
  create: () => Promise<T>,
): Promise<T> {
  if (await find()) {
    throw new Error(
      `Refusing to take over ${what}, which already exists. Choose another name. If an interrupted deploy made it, delete it in Lightsail and deploy again.`,
    );
  }
  let answer: T;
  try {
    answer = await create();
  } catch (error) {
    throw mapToStandardCreateError(error);
  }
  checkOperations(answer, `create ${what}`);
  return answer;
}

/** A change to a live resource. */
export type Change = {
  /** Such as `attach the disk`. */
  name: string;
  needed: boolean;
  send: () => Promise<object>;
  /** Whether Lightsail has made the change. By default, when none is needed. */
  settled?: boolean;
};

/**
 * Makes the changes one at a time, and waits until a read shows each. It never
 * sends a change twice. Each attempt needs the changes for a new read.
 */
export async function makeChanges(
  changes: Change[],
  context: Context,
): Promise<void> {
  const sent = (context?.sent ?? []) as string[];
  for (const { name, needed, settled = !needed, ...call } of changes) {
    if (sent.includes(name)) {
      if (settled) continue;
      throw waiting(`Lightsail to ${name}`, context);
    }
    if (!needed) continue;
    await send(name, call.send);
    throw waiting(`Lightsail to ${name}`, context, { sent: [...sent, name] });
  }
}

/** Deletes a resource, and waits until it is gone. Sends the delete once. */
export async function deleteNamed<T>(
  what: string,
  context: Context,
  calls: {
    find: () => Promise<T | undefined>;
    /** Runs until the delete is sent. Throws to wait or to refuse. */
    before?: (live: T) => Promise<void>;
    remove: () => Promise<object>;
  },
): Promise<void> {
  await keepContext(context, async () => {
    const live = await calls.find();
    if (!live) return;
    if (!context?.deleting) {
      await calls.before?.(live);
      let answer: object;
      try {
        answer = await calls.remove();
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "not found") return;
        if (known?.kind === "refused") {
          throw new ResourceDeletionRefusedError(
            `Lightsail refused to delete ${what}: ${messageOf(error)}`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
      checkOperations(answer, `delete ${what}`);
    }
    throw waiting(`Lightsail to delete ${what}`, context, { deleting: true });
  });
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

type LiveTags = { tags?: { key?: string; value?: string }[] };

export const liveTags = (live: LiveTags): Tags =>
  tagsOfList(live.tags, "key", "value");

/** Lightsail also has tags without a value. */
export const tagRequest = (tags: Tags | undefined) => {
  const entries = Object.entries(tags ?? {});
  return entries.length === 0
    ? undefined
    : entries.map(([key, value]) => (value ? { key, value } : { key }));
};

export function tagChanges(
  resourceName: string,
  live: LiveTags,
  wanted: Tags = {},
): Change[] {
  const current = liveTags(live);
  const tagKeys = Object.keys(current).filter(
    (name) => !Object.hasOwn(wanted, name),
  );
  const tags = tagRequest(
    Object.fromEntries(
      Object.entries(wanted).filter(([name, value]) => current[name] !== value),
    ),
  );
  const lightsail = lightsailClient();
  return [
    {
      name: `remove tags from ${resourceName}`,
      needed: tagKeys.length > 0,
      send: () => lightsail.untagResource({ resourceName, tagKeys }),
    },
    {
      name: `set tags of ${resourceName}`,
      needed: tags !== undefined,
      send: () => lightsail.tagResource({ resourceName, tags: tags! }),
    },
  ];
}

const autoSnapshot = v.strictObject({
  addOnType: v.literal("AutoSnapshot"),
  autoSnapshotAddOnRequest: v.optional(
    v.strictObject({
      snapshotTimeOfDay: v.pipe(
        v.string(),
        v.regex(
          /^([01]\d|2[0-3]):00$/,
          'Expected a full hour, such as "06:00"',
        ),
      ),
    }),
  ),
});
const stopOnIdle = v.strictObject({
  addOnType: v.literal("StopInstanceOnIdle"),
  stopInstanceOnIdleRequest: v.optional(
    v.strictObject({
      threshold: v.optional(text),
      duration: v.optional(text),
    }),
  ),
});

export type AutoSnapshot = v.InferOutput<typeof autoSnapshot>;
export type AddOn = AutoSnapshot | v.InferOutput<typeof stopOnIdle>;

const once = <const T extends v.GenericSchema<AddOn, AddOn>>(addOn: T) =>
  v.pipe(
    v.array(addOn),
    v.check(
      (list) =>
        new Set(list.map((entry) => entry.addOnType)).size === list.length,
      "Expected each add-on only once",
    ),
  );

export const diskAddOnsValue = once(autoSnapshot);
export const instanceAddOnsValue = once(
  v.variant("addOnType", [autoSnapshot, stopOnIdle]),
);

type LiveAddOn = {
  name?: string;
  status?: string;
  snapshotTimeOfDay?: string;
  threshold?: string;
  duration?: string;
};
type LiveAddOns = { addOns?: LiveAddOn[] };

// The blueprint has no list of the states. Every state that doesn't say that
// the add-on is off, such as Disabled, counts as on.
const addOnsThatAreOn = (live: LiveAddOns) =>
  (live.addOns ?? []).filter(
    ({ name, status }) => name && !/^(disabl|terminat)/i.test(status ?? ""),
  );

const settingsOf = (addOn: AddOn): LiveAddOn =>
  addOn.addOnType === "AutoSnapshot"
    ? { ...addOn.autoSnapshotAddOnRequest }
    : { ...addOn.stopInstanceOnIdleRequest };

const hasSettings = (live: LiveAddOn, addOn: AddOn) =>
  Object.entries(settingsOf(addOn)).every(
    ([name, value]) =>
      value === undefined || live[name as keyof LiveAddOn] === value,
  );

const fromLive = ({
  name,
  snapshotTimeOfDay,
  threshold,
  duration,
}: LiveAddOn) =>
  (name === "AutoSnapshot"
    ? {
        addOnType: name,
        ...(snapshotTimeOfDay && {
          autoSnapshotAddOnRequest: { snapshotTimeOfDay },
        }),
      }
    : {
        addOnType: name,
        stopInstanceOnIdleRequest: {
          ...(threshold && { threshold }),
          ...(duration && { duration }),
        },
      }) as AddOn;

/** Returns the live add-ons, or nothing if config has no list of them. */
export function observedAddOns<T extends AddOn>(
  live: LiveAddOns,
  wanted: T[] | undefined,
): { AddOns?: T[] } {
  if (!Array.isArray(wanted)) return {};
  const on = addOnsThatAreOn(live);
  const known = wanted.flatMap((addOn) => {
    const entry = on.find(({ name }) => name === addOn.addOnType);
    if (!entry) return [];
    return [hasSettings(entry, addOn) ? addOn : (fromLive(entry) as T)];
  });
  const others = on.filter(
    ({ name }) => !wanted.some(({ addOnType }) => addOnType === name),
  );
  return { AddOns: [...known, ...others.map((entry) => fromLive(entry) as T)] };
}

/**
 * Without a list in config, only the add-ons that config had before are
 * disabled.
 */
export function addOnChanges(
  resourceName: string,
  live: LiveAddOns,
  wanted: AddOn[] | undefined,
  recorded: AddOn[] | undefined,
): Change[] {
  const lightsail = lightsailClient();
  const on = addOnsThatAreOn(live);
  const isOn = (type: string) => on.some(({ name }) => name === type);
  const enable = (wanted ?? []).map((addOnRequest): Change => ({
    name: `enable ${addOnRequest.addOnType} of ${resourceName}`,
    needed: !on.some(
      (entry) =>
        entry.name === addOnRequest.addOnType &&
        hasSettings(entry, addOnRequest),
    ),
    // Lightsail can return a setting in another form than it takes.
    settled: isOn(addOnRequest.addOnType),
    send: () => lightsail.enableAddOn({ resourceName, addOnRequest }),
  }));
  const types = ["AutoSnapshot", "StopInstanceOnIdle"] as const;
  const disable = types
    .filter(
      (type) =>
        !wanted?.some(({ addOnType }) => addOnType === type) &&
        (wanted !== undefined ||
          recorded?.some(({ addOnType }) => addOnType === type)),
    )
    .map((addOnType): Change => ({
      name: `disable ${addOnType} of ${resourceName}`,
      needed: isOn(addOnType),
      send: () => lightsail.disableAddOn({ resourceName, addOnType }),
    }));
  return [...enable, ...disable];
}

export const restoreDateValue = v.pipe(
  v.string(),
  v.regex(/^\d{4}-\d{2}-\d{2}$/, "Expected a date in the form YYYY-MM-DD"),
);

/** Why the params that choose a snapshot don't go together. */
export function restoreProblem(
  params: { RestoreDate?: string; UseLatestRestorableAutoSnapshot?: true },
  [snapshotParam, snapshot]: [string, string | undefined],
  [sourceParam, source]: [string, string | undefined],
): string | undefined {
  const date = params.RestoreDate !== undefined;
  const latest = params.UseLatestRestorableAutoSnapshot === true;
  if (snapshot !== undefined && (source !== undefined || date || latest)) {
    return `${snapshotParam} names a manual snapshot, so it can't go with ${sourceParam}, RestoreDate or UseLatestRestorableAutoSnapshot.`;
  }
  if (date && latest) {
    return "Set either RestoreDate or UseLatestRestorableAutoSnapshot, not both.";
  }
  if ((source !== undefined) !== (date || latest)) {
    return `An automatic snapshot needs ${sourceParam}, and either RestoreDate or UseLatestRestorableAutoSnapshot.`;
  }
  return undefined;
}

export const findInstance = async (instanceName: string) =>
  (
    await findNamed(`The Lightsail instance ${instanceName}`, () =>
      lightsailClient().getInstance({ instanceName }),
    )
  )?.instance;

/** Throws if there is no instance to attach something to. */
export async function checkInstanceExists(name: string): Promise<void> {
  if (await findInstance(name)) return;
  throw new Error(
    `Lightsail has no instance named ${name}, so nothing was detached. Check AttachedTo.`,
  );
}
