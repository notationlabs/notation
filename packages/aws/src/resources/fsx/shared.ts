import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type {
  DescribeSnapshotsOutput,
  DescribeVolumesOutput,
} from "@notation/blueprints-aws-fsx";
import {
  isPlainObject,
  isUnknownAfterApply,
  ResourceDeletionRefusedError,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import { change, orMissing, readOrMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { canonical } from "src/resources/utils/live-form";
import { onlyConfigured } from "src/resources/utils/only-configured";
import { removedMember } from "src/resources/utils/removed-member";
import {
  replaceTags,
  tagList,
  tagsOfList,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext } from "src/resources/utils/wait";
import { waitingLong } from "src/resources/utils/wait-long";
import { fSxClient } from "./client";

// What file systems and volumes have in common. Both hold data, both take
// their settings in an object for each kind, and both finish a change after the
// call that starts it.

export type Context = ResourceOperationContext | undefined;

type Members = Record<string, unknown>;

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const whole = (min: number, max = 2_147_483_647) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

export const fsxId = (prefix: string) =>
  v.pipe(
    v.string(),
    v.regex(
      new RegExp(`^${prefix}-[0-9a-f]{8,}$`),
      `Expected an ID that starts with ${prefix}-`,
    ),
  );

/**
 * Returns the error to throw for a create that failed. AWS says `not found` for
 * a backup or a parent that doesn't exist, and deploy would take that for the
 * new resource.
 */
export function createError(error: unknown): unknown {
  const known = matchError(error);
  return known?.kind === "not found"
    ? error
    : mapToStandardCreateError(error, { known });
}

/** The choice that both resources need before a delete. */
export const skipFinalBackup = {
  /**
   * Whether AWS deletes the data without a last backup. Without a backup, the
   * data is lost when the resource is deleted.
   */
  SkipFinalBackup: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
} as const;

/** Returns whether to skip the last backup, or refuses if nobody chose. */
export function recordedChoice(
  what: string,
  recorded: { SkipFinalBackup?: boolean },
): boolean {
  if (typeof recorded.SkipFinalBackup === "boolean") {
    return recorded.SkipFinalBackup;
  }
  throw new ResourceDeletionRefusedError(
    `Notation doesn't know whether the data of ${what} may be lost. Set SkipFinalBackup and deploy, and then delete it.`,
  );
}

/** The lists whose order has a meaning. */
const ORDERED = new Set(["ClientConfigurations"]);

/**
 * Returns the value of config if AWS has the same one. AWS fills in members
 * that config leaves out, and the blueprint doesn't list them, so this shows
 * only the members that config sets.
 */
export function observed<T>(wanted: T, live: unknown): T | undefined {
  const found = onlyConfigured(live, wanted);
  if (found === undefined || found === null) {
    return isEmpty(wanted) ? wanted : undefined;
  }
  return sameValue(canonical(wanted, ORDERED), canonical(found, ORDERED))
    ? wanted
    : (found as T);
}

const isEmpty = (value: unknown): boolean =>
  value === false ||
  value === 0 ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

/**
 * Returns the live settings of an object such as `OntapConfiguration`. A member
 * that AWS can't change is returned as config has it.
 */
export const observedMembers = <T extends object>(
  wanted: T | undefined,
  live: object | undefined,
  updatable: readonly string[],
): T | undefined =>
  wanted &&
  (Object.fromEntries(
    Object.entries(wanted).flatMap(([name, value]) => {
      const found = updatable.includes(name)
        ? observed(value, (live as Members | undefined)?.[name])
        : value;
      return found === undefined ? [] : [[name, found]];
    }),
  ) as T);

/** Returns the members of `names` that AWS has another value for. */
export const changedMembers = (
  wanted: object | undefined,
  live: object | undefined,
  names: readonly string[],
): Members =>
  Object.fromEntries(
    Object.entries(wanted ?? {}).filter(
      ([name, value]) =>
        value !== undefined &&
        names.includes(name) &&
        observed(value, (live as Members | undefined)?.[name]) !== value,
    ),
  );

const known = (value: unknown) => !isUnknownAfterApply(value);

/**
 * Returns why AWS can't make a change of the settings at `path`, or undefined
 * if it can. AWS doesn't say what an update does with a setting that it leaves
 * out, so none can be removed.
 */
export function refusedChange(
  path: string,
  previous: unknown,
  desired: unknown,
  updatable: readonly string[],
): string | undefined {
  if (!known(previous) || !known(desired)) return undefined;
  const before = isPlainObject(previous) ? previous : {};
  const after = isPlainObject(desired) ? desired : {};
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const label = `${path}.${name}`;
    if (!known(before[name]) || !known(after[name])) continue;
    if (!updatable.includes(name)) {
      if (!sameValue(before[name], after[name])) {
        return `AWS can't change ${label} later. ${MAKE_ANOTHER}`;
      }
      continue;
    }
    const removed = removedMember(before[name], after[name], label);
    if (removed) return cannotRemove(removed);
  }
  return undefined;
}

export const MAKE_ANOTHER =
  "Make another one with the new value, copy the data, and then remove this one.";

export const cannotRemove = (name: string) =>
  `AWS doesn't say what an update that leaves out ${name} does. Set it to the value that you want instead of removing it.`;

type Action = {
  AdministrativeActionType: string;
  RequestTime?: Date;
  Status?: string;
  FailureDetails?: { Message?: string };
};

/** What both resources report about their state. */
export type Reported = {
  Lifecycle?: string;
  ResourceARN?: string;
  Tags?: { Key: string; Value: string }[];
  AdministrativeActions?: Action[];
};

/** How often a read can lack the update that a call started. */
const STALE_READS = 3;

/**
 * Updates a resource, and waits until AWS has made the change. AWS accepts an
 * update before it makes it, and reports in an administrative action whether it
 * worked. It can go on optimizing for hours after that, which needs no wait.
 */
export const updateAndWait = <Live extends Reported>(
  what: string,
  context: Context,
  calls: {
    action: "FILE_SYSTEM_UPDATE" | "VOLUME_UPDATE";
    read: () => Promise<Live>;
    /** The states in which AWS accepts no update. */
    changing: readonly string[];
    /** Returns the call to make, or undefined if nothing differs. */
    plan: (live: Live) => (() => Promise<unknown>) | undefined;
    /** Changes that AWS makes at once, such as tags. */
    finish: (live: Live) => Promise<void>;
  },
): Promise<void> =>
  keepContext(context, async () => {
    const live = await calls.read();
    const newest = (live.AdministrativeActions ?? [])
      .filter((entry) => entry.AdministrativeActionType === calls.action)
      .map((entry) => ({ ...entry, at: entry.RequestTime?.getTime() ?? 0 }))
      .sort((a, b) => b.at - a.at)[0];
    const waitForState = () => {
      if (live.Lifecycle && calls.changing.includes(live.Lifecycle)) {
        throw waitingLong(`${what}, which is ${live.Lifecycle}`, context);
      }
    };
    if (typeof context?.updatedAfter !== "number") {
      waitForState();
      const call = calls.plan(live);
      if (call) {
        await change(call);
        throw waitingLong(`AWS to update ${what}`, context, {
          updatedAfter: newest?.at ?? 0,
        });
      }
    } else if (newest && newest.at > context.updatedAfter) {
      const status = newest.Status;
      if (status === "FAILED" || status === "CANCELLED") {
        throw new Error(
          `AWS reports ${status} for the update of ${what}. ${newest.FailureDetails?.Message ?? ""} Fix the cause, then deploy again.`,
        );
      }
      if (
        status === "PENDING" ||
        status === "IN_PROGRESS" ||
        status === "PAUSED"
      ) {
        throw waitingLong(`AWS to update ${what}`, context);
      }
      waitForState();
    } else {
      waitForState();
      // Not every change gets an action, such as one of a password.
      const stale = Number(context.stale ?? 0);
      if (stale < STALE_READS) {
        throw waitingLong(`AWS to update ${what}`, context, {
          stale: stale + 1,
        });
      }
    }
    await calls.finish(live);
  });

/** Deletes a resource, and waits until AWS doesn't return it any more. */
export const deleteAndWait = <Live extends Reported>(
  what: string,
  context: Context,
  calls: {
    read: () => Promise<Live>;
    /** The states in which AWS accepts no delete. */
    changing: readonly string[];
    /** Returns the call to make. Throws if the delete isn't safe. */
    plan: (live: Live) => Promise<() => Promise<unknown>>;
    /** Why AWS can refuse the delete. */
    advice: string;
    failure: (live: Live) => string;
  },
): Promise<void> =>
  keepContext(context, async () => {
    const live = await orMissing(calls.read());
    if (!live) return;
    if (context?.deleting && live.Lifecycle === "FAILED") {
      throw new Error(
        `AWS couldn't delete ${what}. ${calls.failure(live)}Check it in AWS, then try again.`,
      );
    }
    if (!context?.deleting && live.Lifecycle !== "DELETING") {
      if (live.Lifecycle && calls.changing.includes(live.Lifecycle)) {
        throw waitingLong(`${what}, which is ${live.Lifecycle}`, context);
      }
      const call = await calls.plan(live);
      try {
        await call();
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "not found") return;
        if (known?.kind !== "refused" && known?.kind !== "invalid input") {
          throw mapToStandardError(error, { known });
        }
        throw new ResourceDeletionRefusedError(
          `AWS refused to delete ${what}: ${messageOf(error)} ${calls.advice}`,
          { cause: error },
        );
      }
    }
    throw waitingLong(`AWS to delete ${what}`, context, { deleting: true });
  });

/** Makes the tags of a resource equal to `wanted`. */
export async function writeTags(live: Reported, wanted: Tags = {}) {
  const ResourceARN = tagTarget(live.ResourceARN, "ResourceARN");
  const fsx = fSxClient();
  await change(() =>
    replaceTags(tagsOfList(live.Tags, "Key", "Value"), wanted, {
      untag: (TagKeys) => fsx.untagResource({ ResourceARN, TagKeys }),
      tag: (tags) =>
        fsx.tagResource({
          ResourceARN,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}

async function allPages<Entry>(
  page: (token: string | undefined) => Promise<{
    entries: Entry[] | undefined;
    next: string | undefined;
  }>,
): Promise<Entry[]> {
  const entries: Entry[] = [];
  const tokens = new Set<string>();
  let token: string | undefined;
  do {
    const result = await page(token);
    entries.push(...(result.entries ?? []));
    token = result.next || undefined;
    if (token && tokens.has(token)) {
      throw new Error("FSx returned the same page of a list again");
    }
    if (token) tokens.add(token);
  } while (token);
  return entries;
}

export type LiveVolume = DescribeVolumesOutput["Volumes"][number];

/** Returns the volumes of a file system, with the root volumes that AWS makes. */
export const volumesOf = (FileSystemId: string): Promise<LiveVolume[]> =>
  readOrMissing("The file system", () =>
    allPages(async (NextToken) => {
      const { Volumes, NextToken: next } = await fSxClient().describeVolumes({
        Filters: [{ Name: "file-system-id", Values: [FileSystemId] }],
        NextToken,
      });
      return { entries: Volumes, next };
    }),
  );

export const snapshotsOf = (
  VolumeId: string,
): Promise<DescribeSnapshotsOutput["Snapshots"]> =>
  readOrMissing("The volume", () =>
    allPages(async (NextToken) => {
      const { Snapshots, NextToken: next } =
        await fSxClient().describeSnapshots({
          Filters: [{ Name: "volume-id", Values: [VolumeId] }],
          NextToken,
        });
      return { entries: Snapshots, next };
    }),
  );
