import * as v from "valibot";
import {
  ResourceNotFoundError,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  DescribeCacheClustersOutput,
  ModifyReplicationGroupInput,
} from "@notation/blueprints-aws-elasticache";
import { mapToStandardError } from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { observedSettings } from "src/resources/utils/settings";
import {
  replaceTags,
  tagList,
  tagsOfList,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { elastiCacheClient } from "./client";

/** ElastiCache stores names in lowercase, so another form would never match. */
export const cacheName = (maxLength: number) =>
  v.pipe(
    v.string(),
    v.maxLength(maxLength),
    v.regex(
      /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/,
      "Expected lowercase letters, digits and single hyphens, starting with a letter",
    ),
  );

/** The name of something that the caller made, or that AWS did. */
export const lowercaseName = v.pipe(
  v.string(),
  v.regex(/^[^A-Z]+$/, "Expected lowercase, as ElastiCache stores the name"),
);

export const wholeNumber = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

export const engineVersion = v.pipe(
  v.string(),
  v.regex(/^\d+(\.(\d+|x))*$/, 'Expected a version such as "8.0"'),
);

const time = "([01]\\d|2[0-3]):[0-5]\\d";
const day = "(mon|tue|wed|thu|fri|sat|sun)";

export const maintenanceWindow = v.pipe(
  v.string(),
  v.regex(
    new RegExp(`^${day}:${time}-${day}:${time}$`),
    "Expected a weekly window in UTC, in lowercase, such as sun:05:00-sun:06:00",
  ),
);

export const snapshotWindow = v.pipe(
  v.string(),
  v.regex(
    new RegExp(`^${time}-${time}$`),
    "Expected a daily window in UTC, such as 03:00-04:00",
  ),
);

export const logDelivery = v.pipe(
  v.array(
    v.strictObject({
      LogType: v.picklist(["slow-log", "engine-log"]),
      DestinationType: v.picklist(["cloudwatch-logs", "kinesis-firehose"]),
      DestinationDetails: v.union([
        v.strictObject({
          CloudWatchLogsDetails: v.strictObject({ LogGroup: v.string() }),
        }),
        v.strictObject({
          KinesisFirehoseDetails: v.strictObject({
            DeliveryStream: v.string(),
          }),
        }),
      ]),
      LogFormat: v.picklist(["text", "json"]),
    }),
  ),
  v.check(
    (logs) => new Set(logs.map((log) => log.LogType)).size === logs.length,
    "Expected each LogType at most once",
  ),
);

export type LogDelivery = v.InferOutput<typeof logDelivery>;
type LiveLogs = ModifyReplicationGroupInput["LogDeliveryConfigurations"];

/**
 * Returns the request that makes the logs equal to `wanted`. A log type that
 * the request leaves out might go on, so it is turned off by name.
 */
export function logChanges(wanted: LogDelivery, live: LiveLogs): LiveLogs {
  const types = new Set<string>(wanted.map((log) => log.LogType));
  return [
    ...wanted.map((log) => ({ ...log, Enabled: true })),
    ...(live ?? [])
      .filter((log) => log.LogType && !types.has(log.LogType))
      .map(({ LogType }) => ({ LogType, Enabled: false })),
  ];
}

/** Compares two versions. A part that is missing or `x` matches any number. */
export function compareVersions(a: string, b: string): number {
  const other = b.split(".");
  for (const [i, part] of a.split(".").entries()) {
    const difference = Number(part) - Number(other[i]);
    if (Number.isNaN(difference)) return 0;
    if (difference !== 0) return difference;
  }
  return 0;
}

/**
 * Returns the version of config if the live one is the same or newer. AWS
 * returns `7.1.0` for `7.1`, and it can install minor versions by itself.
 * ElastiCache can't go back to an older version, so that is no change to undo.
 */
export const observedVersion = (
  wanted: string | undefined,
  live: string | undefined,
) =>
  wanted !== undefined &&
  live !== undefined &&
  compareVersions(live, wanted) >= 0
    ? wanted
    : live;

type EngineParams = { Engine?: string; EngineVersion?: string };

/** Why ElastiCache can't change the engine or its version in place. */
export function rejectEngine(
  previous: EngineParams,
  desired: EngineParams,
): string | undefined {
  const { Engine: from, EngineVersion: old } = previous;
  const { Engine: to, EngineVersion: next } = desired;
  if (typeof from !== "string" || typeof to !== "string") return undefined;
  if (from !== to) {
    return from === "redis" && to === "valkey"
      ? undefined
      : `ElastiCache can only change the engine from redis to valkey, not from ${from} to ${to}. Declare another cache with its own ID and name instead.`;
  }
  return typeof old === "string" &&
    typeof next === "string" &&
    compareVersions(next, old) < 0
    ? `ElastiCache can't go back from version ${old} to ${next} without a new cache, which loses the data. Set EngineVersion back.`
    : undefined;
}

/** The message for a change of a param that only a create can send. */
export const fixedParam = (name: string) => () =>
  `ElastiCache uses ${name} only when it creates the cache, and a new cache would lose the data. Set ${name} back, or declare another cache with its own ID and name.`;

export type LiveCluster = DescribeCacheClustersOutput["CacheClusters"][number];

/** Reads a cluster with its nodes. */
export async function readCluster(
  CacheClusterId: string,
  resource: string,
): Promise<LiveCluster> {
  const elastiCache = elastiCacheClient();
  let found: LiveCluster | undefined;
  try {
    found = await findEntry(
      async (Marker) => {
        const page = await elastiCache.describeCacheClusters({
          CacheClusterId,
          ShowCacheNodeInfo: true,
          Marker,
        });
        return { entries: page.CacheClusters, next: page.Marker };
      },
      (entry) => [entry.CacheClusterId],
      [CacheClusterId],
    );
  } catch (error) {
    const known = matchError(error, elastiCache.describeCacheClusters);
    if (known?.kind !== "not found") throw mapToStandardError(error, { known });
  }
  if (!found || found.CacheClusterStatus === "deleted") {
    throw new ResourceNotFoundError(`${resource} was not found`);
  }
  return found;
}

/** The settings that only a cluster returns, also for a replication group. */
export const clusterSettings = (live: LiveCluster) => ({
  CacheParameterGroupName: live.CacheParameterGroup?.CacheParameterGroupName,
  SecurityGroupIds: live.SecurityGroups?.map((group) => group.SecurityGroupId),
  PreferredMaintenanceWindow: live.PreferredMaintenanceWindow,
  // An inactive topic gets no notifications.
  NotificationTopicArn:
    live.NotificationConfiguration?.TopicStatus === "inactive"
      ? undefined
      : live.NotificationConfiguration?.TopicArn,
});

/**
 * Returns the params in `patch` that have another value than `live`. A request
 * with only these can't change anything else, whether ElastiCache keeps what a
 * request leaves out or not.
 */
export function changedSettings<Params extends object, K extends keyof Params>(
  names: readonly K[],
  patch: object,
  params: Params,
  live: Params,
): Partial<Pick<Params, K>> {
  const observed = observedSettings(names, live, params);
  return Object.fromEntries(
    names
      .filter(
        (name) =>
          name in patch &&
          params[name] !== undefined &&
          !sameValue(params[name], observed[name]),
      )
      .map((name) => [name, params[name]]),
  ) as Partial<Pick<Params, K>>;
}

export async function readTags(ResourceName: string): Promise<Tags> {
  const elastiCache = elastiCacheClient();
  try {
    const { TagList } = await elastiCache.listTagsForResource({ ResourceName });
    return tagsOfList(TagList, "Key", "Value");
  } catch (error) {
    throw mapToStandardError(error, {
      known: matchError(error, elastiCache.listTagsForResource),
    });
  }
}

/** Replaces the tags of `name`, and makes deploy wait while it is busy. */
export async function writeTags(
  name: string,
  context: ResourceOperationContext | undefined,
  arn: string | undefined,
  wanted: Tags = {},
): Promise<void> {
  const elastiCache = elastiCacheClient();
  const ResourceName = tagTarget(arn, "ARN");
  const current = await readTags(ResourceName);
  if (sameValue(current, wanted)) return;
  await sendChange(name, context, () =>
    replaceTags(current, wanted, {
      untag: (TagKeys) =>
        elastiCache.removeTagsFromResource({ ResourceName, TagKeys }),
      tag: (tags) =>
        elastiCache.addTagsToResource({
          ResourceName,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}

/** Returns undefined instead of throwing if the resource doesn't exist. */
export async function unlessMissing<T>(
  answer: Promise<T>,
): Promise<T | undefined> {
  try {
    return await answer;
  } catch (error) {
    if (ResourceNotFoundError.is(error)) return undefined;
    throw error;
  }
}

const CHANGING = [
  "creating",
  "modifying",
  "snapshotting",
  "rebooting cluster nodes",
];

/** Waits until ElastiCache accepts another change of the cache. */
export function checkSettled(
  cache: string,
  status: string | undefined,
  context: ResourceOperationContext | undefined,
  failed: string[] = [],
): void {
  checkState(
    cache,
    status,
    { changing: [...CHANGING, "deleting"], failed },
    context,
  );
}

const BUSY_ERRORS = [
  "InvalidReplicationGroupStateFault",
  "InvalidCacheClusterStateFault",
  // "The parameter timeout is being modified."
  "InvalidCacheParameterGroupStateFault",
  "InvalidUserStateFault",
  "InvalidUserGroupStateFault",
];

/** How often deploy sends a change again that ElastiCache refuses as busy. */
const BUSY_RETRIES = 5;

/**
 * Returns the error that makes deploy wait, if ElastiCache refused a change for
 * the state of what it changes. A cache can look available a moment before it
 * accepts a change. A refusal can also be lasting, such as for a global
 * datastore, so this returns undefined after a few times.
 */
export function waitIfBusy(
  name: string,
  context: ResourceOperationContext | undefined,
  error: unknown,
  done: ResourceOperationContext = {},
): Error | undefined {
  const code = matchError(error)?.code;
  const refusals = Number(context?.refusals ?? 0);
  return code !== undefined &&
    BUSY_ERRORS.includes(code) &&
    refusals < BUSY_RETRIES
    ? waiting(`${name} to accept a change`, context, {
        ...done,
        refusals: refusals + 1,
      })
    : undefined;
}

/** Sends a change, and maps its error. */
export async function sendChange(
  name: string,
  context: ResourceOperationContext | undefined,
  send: () => Promise<unknown>,
): Promise<void> {
  try {
    await send();
  } catch (error) {
    throw waitIfBusy(name, context, error) ?? mapToStandardError(error);
  }
}

/**
 * Returns the request that sets the topic. It also turns the notifications on,
 * because a topic can be there and inactive.
 */
export const topicChange = (
  patch: object,
  NotificationTopicArn: string | undefined,
) =>
  "NotificationTopicArn" in patch && NotificationTopicArn !== undefined
    ? { NotificationTopicArn, NotificationTopicStatus: "active" as const }
    : {};

/** How often a cache can still be available after the call that deletes it. */
const STALE_READS = 3;

/**
 * Deletes a cache, and waits until it is gone. Never sends the delete twice,
 * because ElastiCache refuses one for a cache that it is deleting.
 */
export async function deleteCache(
  cache: string,
  context: ResourceOperationContext | undefined,
  readStatus: () => Promise<string>,
  remove: () => Promise<unknown>,
): Promise<void> {
  await keepContext(context, async () => {
    const status = await unlessMissing(readStatus());
    if (status === undefined) return;
    const waits = Number(context?.waits ?? 0);
    if (status === "deleting" || context?.deletedAt !== undefined) {
      const deletedAt = Number(context?.deletedAt ?? waits);
      // The final backup can fail, and ElastiCache then keeps the cache.
      if (status === "available" && waits - deletedAt > STALE_READS) {
        throw new Error(
          `ElastiCache accepted the delete of ${cache}, but the cache is available again. Check its events in the ElastiCache console before you try again.`,
        );
      }
      throw waiting(`ElastiCache to delete ${cache}`, context, { deletedAt });
    }
    if (CHANGING.includes(status)) {
      throw waiting(`${cache}, which is ${status}`, context);
    }
    await sendChange(cache, context, async () => {
      try {
        await remove();
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "not found") return;
        if (known?.code !== "SnapshotAlreadyExistsFault") throw error;
        throw new Error(
          `ElastiCache didn't delete ${cache}, because a backup with the name of its FinalSnapshotIdentifier exists. Deploy another FinalSnapshotIdentifier first, then delete the cache.`,
          { cause: error },
        );
      }
    });
    throw waiting(`ElastiCache to delete ${cache}`, context, {
      deletedAt: waits,
    });
  });
}

/** The states of a user or a user group that end by themselves. */
const ACCESS_CHANGING = ["creating", "modifying", "deleting"];

/** Waits until ElastiCache accepts another change of a user or a user group. */
export const checkAccessSettled = (
  subject: string,
  status: string | undefined,
  context: ResourceOperationContext | undefined,
): void =>
  checkState(
    subject,
    status,
    { changing: ACCESS_CHANGING, failed: [] },
    context,
  );

/**
 * Deletes a user or a user group, and waits until it is gone. Never sends an
 * accepted delete twice. `remove` throws a `ResourceDeletionRefusedError` if
 * ElastiCache can't delete it.
 */
export async function deleteAccess(
  subject: string,
  context: ResourceOperationContext | undefined,
  calls: {
    /** Returns undefined if it doesn't exist. */
    readStatus: () => Promise<string | undefined>;
    remove: () => Promise<unknown>;
    /** The code of the error that says that it doesn't exist. */
    missing: string;
  },
): Promise<void> {
  await keepContext(context, async () => {
    const status = await calls.readStatus();
    if (status === undefined) return;
    const waits = Number(context?.waits ?? 0);
    if (status === "deleting" || context?.deletedAt !== undefined) {
      const deletedAt = Number(context?.deletedAt ?? waits);
      if (status === "active" && waits - deletedAt > STALE_READS) {
        throw new Error(
          `ElastiCache accepted the delete of ${subject}, but it is active again. Check it in the ElastiCache console before you try again.`,
        );
      }
      throw waiting(`ElastiCache to delete ${subject}`, context, { deletedAt });
    }
    checkAccessSettled(subject, status, context);
    await sendChange(subject, context, async () => {
      try {
        await calls.remove();
      } catch (error) {
        // A missing service-linked role is also of the kind "not found".
        if (matchError(error)?.code !== calls.missing) throw error;
      }
    });
    throw waiting(`ElastiCache to delete ${subject}`, context, {
      deletedAt: waits,
    });
  });
}
