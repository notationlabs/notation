// Checking level: standard
import * as v from "valibot";
import { isUnknownAfterApply, resource } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, tagTarget, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { elastiCacheClient } from "./client";
import { ElastiCacheCacheParameterGroup } from "./elasti-cache-cache-parameter-group";
import { ElastiCacheCacheSubnetGroup } from "./elasti-cache-cache-subnet-group";
import {
  cacheName,
  changedSettings,
  checkSettled,
  clusterSettings,
  deleteCache,
  engineVersion,
  fixedParam,
  logChanges,
  logDelivery,
  lowercaseName,
  maintenanceWindow,
  observedVersion,
  readCluster,
  readTags,
  rejectEngine,
  sendChange,
  snapshotWindow,
  topicChange,
  unlessMissing,
  wholeNumber,
  writeTags,
  type LiveCluster,
  type LogDelivery,
} from "./shared";

const values = (
  await optionalPackage(
    "elasticache",
    () => import("@notation/blueprints-aws-elasticache/cache-cluster"),
  )
).values;

export type ElastiCacheCacheClusterKey = { CacheClusterId: string };

export type ElastiCacheCacheClusterUpdateParams = {
  Engine: "memcached" | "valkey" | "redis";
  EngineVersion?: string;
  CacheNodeType: string;
  NumCacheNodes: number;
  CacheParameterGroupName?: string;
  SecurityGroupIds?: string[];
  PreferredMaintenanceWindow?: string;
  NotificationTopicArn?: string;
  AutoMinorVersionUpgrade?: boolean;
  SnapshotRetentionLimit?: number;
  SnapshotWindow?: string;
  LogDeliveryConfigurations?: LogDelivery;
  IpDiscovery?: (typeof values)["IpDiscovery"][number];
  FinalSnapshotIdentifier?: string;
  Tags?: Tags;
};

export type ElastiCacheCacheClusterCreateParams = ElastiCacheCacheClusterKey &
  ElastiCacheCacheClusterUpdateParams & {
    AZMode?: (typeof values)["AZMode"][number];
    PreferredAvailabilityZone?: string;
    PreferredAvailabilityZones?: string[];
    CacheSubnetGroupName?: string;
    Port?: number;
    SnapshotArns?: string[];
    SnapshotName?: string;
    TransitEncryptionEnabled?: boolean;
    NetworkType?: (typeof values)["NetworkType"][number];
  };

export type ElastiCacheCacheClusterSchema = {
  Key: ElastiCacheCacheClusterKey;
  CreateParams: ElastiCacheCacheClusterCreateParams;
  UpdateParams: ElastiCacheCacheClusterUpdateParams;
  ReadResult: {
    ARN: string;
    ConfigurationEndpointAddress?: string;
    NodeEndpoints: { Address: string; Port: number }[];
  };
};

const elastiCacheCacheCluster = resource<ElastiCacheCacheClusterSchema>({
  type: "aws/elasticache/ElastiCacheCacheCluster",
  provider: "@notation/aws/resources/elasticache",
  deletes: "cached data",
  requireCreateResult: true,
  // AWS refuses to delete these while a cluster uses them.
  blocksDeleteOf: [
    ElastiCacheCacheSubnetGroup.type,
    ElastiCacheCacheParameterGroup.type,
    "aws/ec2/EC2SecurityGroup",
  ],
});

const elastiCacheCacheClusterSchema = elastiCacheCacheCluster.defineSchema({
  CacheClusterId: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: cacheName(50),
    rejectReplace: fixedParam("CacheClusterId"),
  },
  /** ElastiCache can change `redis` to `valkey`, and no other engine. */
  Engine: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(["memcached", "valkey", "redis"]),
  },
  /** Deploy ignores a newer version than this, because AWS can install one. */
  EngineVersion: {
    propertyType: "param",
    presence: "optional",
    value: engineVersion,
  },
  CacheNodeType: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** 1 for Valkey and Redis OSS, and 1 to 40 for Memcached. */
  NumCacheNodes: {
    propertyType: "param",
    presence: "required",
    value: wholeNumber(1, 40),
  },
  CacheParameterGroupName: {
    propertyType: "param",
    presence: "optional",
    value: lowercaseName,
  },
  SecurityGroupIds: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.array(v.string()), v.minLength(1)),
  },
  /** A weekly window in UTC, such as `sun:05:00-sun:06:00`. */
  PreferredMaintenanceWindow: {
    propertyType: "param",
    presence: "optional",
    value: maintenanceWindow,
  },
  NotificationTopicArn: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  AutoMinorVersionUpgrade: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The days to keep the daily backups. 0 turns them off. */
  SnapshotRetentionLimit: {
    propertyType: "param",
    presence: "optional",
    value: wholeNumber(0, 35),
  },
  /** A daily window in UTC, such as `03:00-04:00`. */
  SnapshotWindow: {
    propertyType: "param",
    presence: "optional",
    value: snapshotWindow,
  },
  LogDeliveryConfigurations: {
    propertyType: "param",
    presence: "optional",
    value: logDelivery,
  },
  IpDiscovery: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.IpDiscovery),
  },
  /** The name of the backup that a delete makes first. */
  FinalSnapshotIdentifier: {
    propertyType: "param",
    presence: "optional",
    value: cacheName(255),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
    default: {},
  },
  AZMode: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.AZMode),
    rejectReplace: fixedParam("AZMode"),
  },
  PreferredAvailabilityZone: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
    rejectReplace: fixedParam("PreferredAvailabilityZone"),
  },
  PreferredAvailabilityZones: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.array(v.string()),
    rejectReplace: fixedParam("PreferredAvailabilityZones"),
  },
  CacheSubnetGroupName: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: lowercaseName,
    rejectReplace: fixedParam("CacheSubnetGroupName"),
  },
  Port: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: wholeNumber(1, 65_535),
    rejectReplace: fixedParam("Port"),
  },
  /** The ARN of a backup file in S3 that fills the new cluster. */
  SnapshotArns: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.array(v.string()), v.length(1)),
    rejectReplace: fixedParam("SnapshotArns"),
  },
  /** The backup that fills the new cluster. */
  SnapshotName: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
    rejectReplace: fixedParam("SnapshotName"),
  },
  TransitEncryptionEnabled: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
    rejectReplace: fixedParam("TransitEncryptionEnabled"),
  },
  NetworkType: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.NetworkType),
    rejectReplace: fixedParam("NetworkType"),
  },
  ARN: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  /** The address that finds every node of a Memcached cluster. */
  ConfigurationEndpointAddress: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  NodeEndpoints: {
    propertyType: "computed",
    presence: "required",
    value: v.array(v.object({ Address: v.string(), Port: v.number() })),
  },
} as const);

/** The params that one modify call can change, as the request names them. */
const SETTINGS = [
  "Engine",
  "EngineVersion",
  "CacheNodeType",
  "CacheParameterGroupName",
  "SecurityGroupIds",
  "PreferredMaintenanceWindow",
  "AutoMinorVersionUpgrade",
  "SnapshotRetentionLimit",
  "SnapshotWindow",
  "IpDiscovery",
] as const;

const OBSERVED = [
  ...SETTINGS,
  "NotificationTopicArn",
  "NumCacheNodes",
  "LogDeliveryConfigurations",
] as const;

/**
 * A Memcached cluster, or a single node of Valkey or Redis OSS. Create fails
 * when a cluster has the ID, and deploy doesn't take it over. It never reboots
 * a cluster, because that deletes the data.
 *
 * Follows the blueprint `aws/elasticache/cache-cluster` at version 1.0.0.
 */
export const ElastiCacheCacheCluster =
  elastiCacheCacheClusterSchema.defineOperations({
    create: async (params) => {
      const problem = invalidSettings(params);
      if (problem) throw new Error(problem);
      const { FinalSnapshotIdentifier: _, Tags, ...settings } = params;
      if (await unlessMissing(describe(params.CacheClusterId))) {
        throw new Error(
          `Refusing to take over an existing cache cluster named ${params.CacheClusterId}. Choose another ID.`,
        );
      }
      const elastiCache = elastiCacheClient();
      try {
        await elastiCache.createCacheCluster({
          ...settings,
          LogDeliveryConfigurations: params.LogDeliveryConfigurations?.length
            ? params.LogDeliveryConfigurations
            : undefined,
          Tags: tagList(Tags, "Key", "Value"),
        });
      } catch (error) {
        const known = matchError(error, elastiCache.createCacheCluster);
        // Deploy takes over a resource that is reported as existing.
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    // The params that can't change are left out.
    read: async ({ CacheClusterId }, context, params) => {
      const live = await describe(CacheClusterId);
      checkSettled(`the cluster ${CacheClusterId}`, status(live), context, [
        "incompatible-network",
        "restore-failed",
      ]);
      return {
        CacheClusterId,
        ...observedSettings(OBSERVED, settingsOf(live, params), params),
        ARN: live.ARN,
        ConfigurationEndpointAddress: live.ConfigurationEndpoint?.Address,
        NodeEndpoints: (live.CacheNodes ?? []).flatMap(({ Endpoint }) =>
          Endpoint ? [{ Address: Endpoint.Address, Port: Endpoint.Port }] : [],
        ),
        Tags: await readTags(tagTarget(live.ARN, "ARN")),
      };
    },

    update: async ({ CacheClusterId }, patch, params, state, context) =>
      keepContext(context, async () => {
        const problem = invalidSettings(params);
        if (problem) throw new Error(problem);
        const live = await describe(CacheClusterId);
        checkSettled(`the cluster ${CacheClusterId}`, status(live), context);
        if (!context?.updated) {
          const unsafe = unsafeChange(live, patch, params);
          if (unsafe) throw new Error(unsafe);
          const changes = {
            ...changedSettings(
              SETTINGS,
              patch,
              params,
              settingsOf(live, params),
            ),
            ...topicChange(patch, params.NotificationTopicArn),
            ...("LogDeliveryConfigurations" in patch &&
              params.LogDeliveryConfigurations && {
                LogDeliveryConfigurations: logChanges(
                  params.LogDeliveryConfigurations,
                  live.LogDeliveryConfigurations,
                ),
              }),
            ...("NumCacheNodes" in patch &&
              nodeChanges(live, params.NumCacheNodes, state.NumCacheNodes)),
          };
          if (Object.keys(changes).length > 0) {
            const pending = unsafePending(live);
            if (pending) throw new Error(pending);
            await sendChange(`the cluster ${CacheClusterId}`, context, () =>
              elastiCacheClient().modifyCacheCluster({
                CacheClusterId,
                ...changes,
                ApplyImmediately: true,
              }),
            );
            throw waiting(
              `ElastiCache to update the cluster ${CacheClusterId}`,
              context,
              { updated: true },
            );
          }
        }
        if ("Tags" in patch)
          await writeTags(
            `the cluster ${CacheClusterId}`,
            context,
            live.ARN,
            params.Tags,
          );
      }),

    delete: async ({ CacheClusterId }, state, context) =>
      deleteCache(
        `the cluster ${CacheClusterId}`,
        context,
        async () => status(await describe(CacheClusterId)),
        () =>
          elastiCacheClient().deleteCacheCluster({
            CacheClusterId,
            FinalSnapshotIdentifier: state.FinalSnapshotIdentifier,
          }),
      ),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing this ElastiCacheCacheCluster would delete its cached data.";
      }
      if (!desired) return undefined;
      for (const name of OBSERVED) {
        if (removedMember(previous[name], desired[name], name)) {
          return `ElastiCache keeps ${name} when an update leaves it out. Set ${name} to the value that you want instead of removing it.`;
        }
      }
      return rejectEngine(previous, desired) ?? invalidSettings(desired);
    },
  });

export type ElastiCacheCacheClusterInstance = InstanceType<
  typeof ElastiCacheCacheCluster
>;

type Params = ElastiCacheCacheClusterCreateParams;

const describe = (id: string) => readCluster(id, "ElastiCacheCacheCluster");

const status = (live: LiveCluster): string => live.CacheClusterStatus;

const settingsOf = (live: LiveCluster, params: Params | undefined) =>
  ({
    ...live,
    ...clusterSettings(live),
    EngineVersion: observedVersion(params?.EngineVersion, live.EngineVersion),
  }) as Partial<Params> as Params;

/** What ElastiCache refuses, or what would lose data later. */
function invalidSettings(params: Params): string | undefined {
  const { Engine, NumCacheNodes, FinalSnapshotIdentifier } = params;
  if (Engine === "memcached") {
    return FinalSnapshotIdentifier === undefined
      ? undefined
      : "ElastiCache can't back up a Memcached cluster. Remove FinalSnapshotIdentifier.";
  }
  return typeof NumCacheNodes === "number" &&
    NumCacheNodes > 1 &&
    !isUnknownAfterApply(Engine)
    ? "A cluster of Valkey or Redis OSS has one node. Use ElastiCacheReplicationGroup for more nodes."
    : undefined;
}

/**
 * Why deploy doesn't change the nodes of a Memcached cluster, which keeps its
 * data only in their memory. This compares with the live cluster, so that
 * deploy accepts a change that someone made in ElastiCache before.
 */
function unsafeChange(
  live: LiveCluster,
  patch: object,
  params: Params,
): string | undefined {
  if (live.Engine !== "memcached") return undefined;
  const changed =
    "CacheNodeType" in patch && params.CacheNodeType !== live.CacheNodeType
      ? "CacheNodeType"
      : "EngineVersion" in patch &&
          params.EngineVersion !== undefined &&
          observedVersion(params.EngineVersion, live.EngineVersion) !==
            params.EngineVersion
        ? "EngineVersion"
        : undefined;
  return (
    changed &&
    `Can't change ${changed} of the cluster ${live.CacheClusterId} from ${live[changed]} to ${params[changed]}, because that can delete all data of a Memcached cluster. Set ${changed} to the live value, or declare another cluster with its own ID and name and move the clients to it.`
  );
}

/** The pending changes that can delete data of a Memcached cluster. */
const UNSAFE_PENDING = [
  "NumCacheNodes",
  "CacheNodeIdsToRemove",
  "CacheNodeType",
  "EngineVersion",
  "ScaleConfig",
] as const;

/**
 * Why deploy can't send any change to a Memcached cluster now. A request with
 * `ApplyImmediately` also applies the changes that wait for the maintenance
 * window, and these can delete data.
 */
function unsafePending(live: LiveCluster): string | undefined {
  if (live.Engine !== "memcached") return undefined;
  const pending = UNSAFE_PENDING.filter((name) => {
    const value = live.PendingModifiedValues?.[name];
    return Array.isArray(value) ? value.length > 0 : value != null;
  });
  return pending.length > 0
    ? `The cluster ${live.CacheClusterId} has a change that waits for the maintenance window (${pending.join(", ")}). Any update by deploy would apply it at once, and that can delete data of a Memcached cluster. Apply or cancel it in ElastiCache, then deploy again.`
    : undefined;
}

/**
 * Returns the request for another number of nodes. A node that is removed
 * loses its data, so deploy removes only nodes that it knows about.
 */
function nodeChanges(
  live: LiveCluster,
  wanted: number,
  recorded: number | undefined,
) {
  const ids = (live.CacheNodes ?? []).map((node) => node.CacheNodeId).sort();
  if (ids.length !== live.NumCacheNodes) {
    throw new Error(
      `ElastiCache lists ${ids.length} of the ${live.NumCacheNodes} nodes of the cluster ${live.CacheClusterId}. Deploy again when it lists all of them.`,
    );
  }
  if (ids.length === wanted) return {};
  if (ids.length < wanted) return { NumCacheNodes: wanted };
  if (recorded === undefined || ids.length > recorded) {
    throw new Error(
      `The cluster ${live.CacheClusterId} has ${ids.length} nodes, and deploy made only ${recorded ?? "some"} of them. Removing nodes deletes the data on them. Set NumCacheNodes to ${ids.length} and deploy to keep them. You can lower it after that.`,
    );
  }
  return {
    NumCacheNodes: wanted,
    CacheNodeIdsToRemove: ids.slice(wanted),
  };
}
