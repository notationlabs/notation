// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  DescribeReplicationGroupsOutput,
  ModifyReplicationGroupInput,
} from "@notation/blueprints-aws-elasticache";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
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
  type LogDelivery,
} from "./shared";

const values = (
  await optionalPackage(
    "elasticache",
    () => import("@notation/blueprints-aws-elasticache/replication-group"),
  )
).values;

export type ElastiCacheReplicationGroupKey = { ReplicationGroupId: string };

export type ElastiCacheReplicationGroupUpdateParams = {
  ReplicationGroupDescription: string;
  Engine: "valkey" | "redis";
  EngineVersion?: string;
  CacheNodeType: string;
  ClusterMode: (typeof values)["ClusterMode"][number];
  NumNodeGroups?: number;
  ReplicasPerNodeGroup: number;
  AutomaticFailoverEnabled?: boolean;
  MultiAZEnabled?: boolean;
  CacheParameterGroupName?: string;
  SecurityGroupIds?: string[];
  PreferredMaintenanceWindow?: string;
  NotificationTopicArn?: string;
  AutoMinorVersionUpgrade?: boolean;
  SnapshotRetentionLimit?: number;
  SnapshotWindow?: string;
  TransitEncryptionEnabled?: boolean;
  TransitEncryptionMode?: (typeof values)["TransitEncryptionMode"][number];
  AuthToken?: string;
  AuthTokenUpdateStrategy?: "ROTATE" | "SET";
  UserGroupIds?: string[];
  LogDeliveryConfigurations?: LogDelivery;
  IpDiscovery?: (typeof values)["IpDiscovery"][number];
  Durability?: (typeof values)["Durability"][number];
  FinalSnapshotIdentifier?: string;
  Tags?: Tags;
};

export type ElastiCacheReplicationGroupCreateParams =
  ElastiCacheReplicationGroupKey &
    ElastiCacheReplicationGroupUpdateParams & {
      PreferredCacheClusterAZs?: string[];
      CacheSubnetGroupName?: string;
      Port?: number;
      SnapshotArns?: string[];
      SnapshotName?: string;
      ServerlessCacheSnapshotName?: string;
      AtRestEncryptionEnabled?: boolean;
      KmsKeyId?: string;
      DataTieringEnabled?: boolean;
      NetworkType?: (typeof values)["NetworkType"][number];
    };

export type ElastiCacheReplicationGroupSchema = {
  Key: ElastiCacheReplicationGroupKey;
  CreateParams: ElastiCacheReplicationGroupCreateParams;
  UpdateParams: ElastiCacheReplicationGroupUpdateParams;
  ReadResult: {
    ARN: string;
    PrimaryEndpointAddress?: string;
    ReaderEndpointAddress?: string;
    ConfigurationEndpointAddress?: string;
  };
};

const elastiCacheReplicationGroup = resource<ElastiCacheReplicationGroupSchema>(
  {
    type: "aws/elasticache/ElastiCacheReplicationGroup",
    provider: "@notation/aws/resources/elasticache",
    deletes: "cached data",
    requireCreateResult: true,
    // AWS refuses to delete these while a group uses them.
    blocksDeleteOf: [
      ElastiCacheCacheSubnetGroup.type,
      ElastiCacheCacheParameterGroup.type,
      "aws/ec2/EC2SecurityGroup",
    ],
  },
);

const elastiCacheReplicationGroupSchema =
  elastiCacheReplicationGroup.defineSchema({
    ReplicationGroupId: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: cacheName(40),
      rejectReplace: fixedParam("ReplicationGroupId"),
    },
    ReplicationGroupDescription: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /** ElastiCache can change `redis` to `valkey`, but not back. */
    Engine: {
      propertyType: "param",
      presence: "required",
      value: v.picklist(["valkey", "redis"]),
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
    /** To enable it later, deploy `compatible` first and move the clients. */
    ClusterMode: {
      propertyType: "param",
      presence: "required",
      value: v.picklist(values.ClusterMode),
    },
    /** The number of shards. Deploy can add shards, but doesn't remove any. */
    NumNodeGroups: {
      propertyType: "param",
      presence: "optional",
      value: wholeNumber(1, 500),
      default: 1,
    },
    /** The number of replicas of each shard, next to its primary node. */
    ReplicasPerNodeGroup: {
      propertyType: "param",
      presence: "required",
      value: wholeNumber(0, 5),
    },
    AutomaticFailoverEnabled: {
      propertyType: "param",
      presence: "optional",
      value: v.boolean(),
    },
    MultiAZEnabled: {
      propertyType: "param",
      presence: "optional",
      value: v.boolean(),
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
    TransitEncryptionEnabled: {
      propertyType: "param",
      presence: "optional",
      value: v.boolean(),
    },
    /** `preferred` also accepts clients without encryption. */
    TransitEncryptionMode: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(values.TransitEncryptionMode),
    },
    /** The password for clients, which must come from a credential source. */
    AuthToken: {
      propertyType: "param",
      presence: "optional",
      sensitive: true,
      value: v.pipe(
        v.string(),
        v.check(() => {
          // A literal would be stored in the state as plain text. Notation
          // doesn't validate the value of a credential. The message of an
          // issue is hidden for a sensitive param, so this throws.
          throw new Error(
            "AuthToken must come from a credential source, such as sources.Env, because Notation would store a plain string in its state.",
          );
        }),
      ),
    },
    /**
     * How deploy gives a group a new token. `ROTATE`, the default, adds it next
     * to the old one. `SET` leaves only the new one.
     */
    AuthTokenUpdateStrategy: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(["ROTATE", "SET"]),
    },
    /** At most one user group, for access control by user. */
    UserGroupIds: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.array(v.string()), v.maxLength(1)),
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
    Durability: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(values.Durability),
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
    PreferredCacheClusterAZs: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.array(v.string()),
      rejectReplace: fixedParam("PreferredCacheClusterAZs"),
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
    /** The ARNs of backup files in S3 that fill the new group. */
    SnapshotArns: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.pipe(v.array(v.string()), v.minLength(1)),
      rejectReplace: fixedParam("SnapshotArns"),
    },
    /** The backup that fills the new group. */
    SnapshotName: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.string(),
      rejectReplace: fixedParam("SnapshotName"),
    },
    /** The backup of a serverless cache that fills the new group. */
    ServerlessCacheSnapshotName: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.string(),
      rejectReplace: fixedParam("ServerlessCacheSnapshotName"),
    },
    AtRestEncryptionEnabled: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.boolean(),
      rejectReplace: fixedParam("AtRestEncryptionEnabled"),
    },
    KmsKeyId: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.string(),
      rejectReplace: fixedParam("KmsKeyId"),
    },
    DataTieringEnabled: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.boolean(),
      rejectReplace: fixedParam("DataTieringEnabled"),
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
    /** The address for writes, without cluster mode. */
    PrimaryEndpointAddress: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
    /** The address for reads, without cluster mode. */
    ReaderEndpointAddress: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
    /** The address for clients in cluster mode. */
    ConfigurationEndpointAddress: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const);

/** The params that one modify call can change, as the request names them. */
const SETTINGS = [
  "ReplicationGroupDescription",
  "Engine",
  "EngineVersion",
  "CacheNodeType",
  "ClusterMode",
  "AutomaticFailoverEnabled",
  "MultiAZEnabled",
  "CacheParameterGroupName",
  "SecurityGroupIds",
  "PreferredMaintenanceWindow",
  "AutoMinorVersionUpgrade",
  "SnapshotRetentionLimit",
  "SnapshotWindow",
  "IpDiscovery",
  "Durability",
] as const;

const OBSERVED = [
  ...SETTINGS,
  "NumNodeGroups",
  "ReplicasPerNodeGroup",
  "NotificationTopicArn",
  "TransitEncryptionEnabled",
  "TransitEncryptionMode",
  "UserGroupIds",
  "LogDeliveryConfigurations",
] as const;

/**
 * A Valkey or Redis OSS cache of one or more shards, each with a primary node
 * and replicas. Create fails when a group has the ID, and deploy doesn't take
 * it over. Deploy never removes a shard.
 *
 * Follows the blueprint `aws/elasticache/replication-group` at version 1.0.0.
 */
export const ElastiCacheReplicationGroup =
  elastiCacheReplicationGroupSchema.defineOperations({
    create: async (params) => {
      const problem = invalidSettings(params);
      if (problem) throw new Error(problem);
      const {
        NumNodeGroups = 1,
        ReplicasPerNodeGroup,
        FinalSnapshotIdentifier: _snapshot,
        AuthTokenUpdateStrategy: _strategy,
        UserGroupIds,
        LogDeliveryConfigurations,
        Tags,
        ...settings
      } = params;
      if (await unlessMissing(readGroup(params.ReplicationGroupId))) {
        throw new Error(
          `Refusing to take over an existing replication group named ${params.ReplicationGroupId}. Choose another ID.`,
        );
      }
      const elastiCache = elastiCacheClient();
      try {
        await elastiCache.createReplicationGroup({
          ...settings,
          ...(params.ClusterMode === "enabled"
            ? { NumNodeGroups, ReplicasPerNodeGroup }
            : { NumCacheClusters: 1 + ReplicasPerNodeGroup }),
          UserGroupIds: UserGroupIds?.length ? UserGroupIds : undefined,
          LogDeliveryConfigurations: LogDeliveryConfigurations?.length
            ? LogDeliveryConfigurations
            : undefined,
          Tags: tagList(Tags, "Key", "Value"),
        });
      } catch (error) {
        const known = matchError(error, elastiCache.createReplicationGroup);
        // Deploy takes over a resource that is reported as existing.
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    // The params that can't change are left out.
    read: async ({ ReplicationGroupId }, context, params) => {
      const group = `the replication group ${ReplicationGroupId}`;
      const live = await readGroup(ReplicationGroupId);
      checkSettled(group, statusOf(live), context, ["create-failed"]);
      const settings = await readSettings(live, params, context);
      const [shard] = live.NodeGroups ?? [];
      return {
        ReplicationGroupId,
        ...observedSettings(OBSERVED, settings, params),
        // ElastiCache never returns the token, only whether there is one.
        ...(params?.AuthToken !== undefined && {
          AuthToken: live.AuthTokenEnabled ? params.AuthToken : null,
        }),
        ARN: live.ARN,
        PrimaryEndpointAddress: shard?.PrimaryEndpoint?.Address,
        ReaderEndpointAddress: shard?.ReaderEndpoint?.Address,
        ConfigurationEndpointAddress: live.ConfigurationEndpoint?.Address,
        Tags: await readTags(tagTarget(live.ARN, "ARN")),
      };
    },

    update: async ({ ReplicationGroupId }, patch, params, _state, context) =>
      keepContext(context, async () => {
        const problem = invalidSettings(params);
        if (problem) throw new Error(problem);
        const group = `the replication group ${ReplicationGroupId}`;
        const elastiCache = elastiCacheClient();
        const live = await readGroup(ReplicationGroupId);
        checkSettled(group, statusOf(live), context);

        // ElastiCache takes one change at a time, so each step ends with a
        // wait, and the next attempt goes on after the steps in `made`.
        const made = (context?.made ?? []) as string[];
        const step = async (name: string, send: () => Promise<unknown>) => {
          await sendChange(group, context, send);
          throw waiting(`ElastiCache to update ${group}`, context, {
            made: [...made, name],
            refusals: 0,
          });
        };

        const shards = shardsOf(live);
        const { NumNodeGroups = 1, ReplicasPerNodeGroup } = params;
        const unsafe = made.length === 0 && unsafeChange(live, patch, params);
        if (unsafe) throw new Error(`Can't update ${group}. ${unsafe}`);
        const token = params.AuthToken;

        const replicas = (
          name: "increaseReplicaCount" | "decreaseReplicaCount",
          changed: Shard[],
        ) =>
          step(name, () =>
            elastiCache[name]({
              ReplicationGroupId,
              ApplyImmediately: true,
              ...(live.ClusterEnabled
                ? {
                    ReplicaConfiguration: changed.map(({ id }) => ({
                      NodeGroupId: id,
                      NewReplicaCount: ReplicasPerNodeGroup,
                    })),
                  }
                : { NewReplicaCount: ReplicasPerNodeGroup }),
            }),
          );

        // Replicas come first, because automatic failover needs one.
        const short = shards.filter(
          (shard) => shard.replicas < ReplicasPerNodeGroup,
        );
        if ("ReplicasPerNodeGroup" in patch && short.length > 0) {
          await replicas("increaseReplicaCount", short);
        }
        if (!made.includes("settings")) {
          const changes = settingChanges(
            live,
            await readSettings(live, params, context),
            patch,
            params,
          );
          if (Object.keys(changes).length > 0) {
            await step("settings", () =>
              elastiCache.modifyReplicationGroup({
                ReplicationGroupId,
                ...changes,
                ApplyImmediately: true,
              }),
            );
          }
        }
        if ("NumNodeGroups" in patch && shards.length < NumNodeGroups) {
          await step("shards", () =>
            elastiCache.modifyReplicationGroupShardConfiguration({
              ReplicationGroupId,
              NodeGroupCount: NumNodeGroups,
              ApplyImmediately: true,
            }),
          );
        }
        const over = shards.filter(
          (shard) => shard.replicas > ReplicasPerNodeGroup,
        );
        if ("ReplicasPerNodeGroup" in patch && over.length > 0) {
          await replicas("decreaseReplicaCount", over);
        }
        if ("Tags" in patch)
          await writeTags(group, context, live.ARN, params.Tags);
        // The token is the last step, because the next deploy would send the
        // same token again if a step after it failed.
        if (
          "AuthToken" in patch &&
          token !== undefined &&
          !made.includes("token")
        ) {
          await step("token", () =>
            elastiCache.modifyReplicationGroup({
              ReplicationGroupId,
              AuthToken: token,
              AuthTokenUpdateStrategy:
                params.AuthTokenUpdateStrategy ?? "ROTATE",
              ApplyImmediately: true,
            }),
          );
        }
      }),

    delete: async ({ ReplicationGroupId }, state, context) =>
      deleteCache(
        `the replication group ${ReplicationGroupId}`,
        context,
        async () => statusOf(await readGroup(ReplicationGroupId)),
        () =>
          elastiCacheClient().deleteReplicationGroup({
            ReplicationGroupId,
            FinalSnapshotIdentifier: state.FinalSnapshotIdentifier,
          }),
      ),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing this ElastiCacheReplicationGroup would delete its cached data.";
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

export type ElastiCacheReplicationGroupInstance = InstanceType<
  typeof ElastiCacheReplicationGroup
>;

type Params = ElastiCacheReplicationGroupCreateParams;
type LiveGroup = DescribeReplicationGroupsOutput["ReplicationGroups"][number];
type Shard = { id: string; replicas: number };

/**
 * Returns the status of a group. While ElastiCache creates a replica, a group
 * can say that it is available, and only the list of its nodes has the replica.
 */
function statusOf({ Status, MemberClusters = [], NodeGroups = [] }: LiveGroup) {
  const ready = NodeGroups.flatMap((shard) => shard.NodeGroupMembers ?? []);
  return Status === "available" && MemberClusters.length > ready.length
    ? "modifying"
    : Status;
}

async function readGroup(ReplicationGroupId: string): Promise<LiveGroup> {
  const elastiCache = elastiCacheClient();
  let found: LiveGroup | undefined;
  try {
    found = await findEntry(
      async (Marker) => {
        const page = await elastiCache.describeReplicationGroups({
          ReplicationGroupId,
          Marker,
        });
        return { entries: page.ReplicationGroups, next: page.Marker };
      },
      (entry) => [entry.ReplicationGroupId],
      [ReplicationGroupId],
    );
  } catch (error) {
    const known = matchError(error, elastiCache.describeReplicationGroups);
    if (known?.kind !== "not found") throw mapToStandardError(error, { known });
  }
  if (!found) {
    throw new ResourceNotFoundError(
      "ElastiCacheReplicationGroup was not found",
    );
  }
  return found;
}

const shardsOf = (live: LiveGroup): Shard[] =>
  (live.NodeGroups ?? []).map((group) => {
    const nodes = group.NodeGroupMembers?.length ?? 0;
    if (nodes === 0) {
      throw new Error(
        `ElastiCache lists no nodes for the shard ${group.NodeGroupId} of the replication group ${live.ReplicationGroupId}. Deploy again when it lists them.`,
      );
    }
    return { id: group.NodeGroupId, replicas: nodes - 1 };
  });

/** Returns the count of the first shard that differs from config, if one does. */
const observedReplicas = (live: LiveGroup, wanted: number | undefined) => {
  const counts = shardsOf(live).map((shard) => shard.replicas);
  return counts.find((count) => count !== wanted) ?? counts[0];
};

/**
 * Returns the live settings by the names of the params. Only the nodes return
 * the version and some of the others.
 */
async function readSettings(
  live: LiveGroup,
  params: Params | undefined,
  context: ResourceOperationContext | undefined,
): Promise<Params> {
  const [memberId] = live.MemberClusters ?? [];
  const member =
    memberId === undefined
      ? undefined
      : await unlessMissing(readCluster(memberId, "ElastiCacheCacheCluster"));
  if (!member) {
    throw waiting(
      `the nodes of the replication group ${live.ReplicationGroupId}`,
      context,
    );
  }
  return {
    ...live,
    ...clusterSettings(member),
    ReplicationGroupDescription: live.Description,
    Engine: live.Engine ?? member.Engine,
    EngineVersion: observedVersion(params?.EngineVersion, member.EngineVersion),
    ClusterMode: clusterMode(live),
    NumNodeGroups: shardsOf(live).length,
    ReplicasPerNodeGroup: observedReplicas(live, params?.ReplicasPerNodeGroup),
    AutomaticFailoverEnabled: ["enabled", "enabling"].includes(
      live.AutomaticFailover,
    ),
    MultiAZEnabled: live.MultiAZ === "enabled",
  } as Partial<Params> as Params;
}

/** Leaves out the members without a value. */
const definedOf = <T extends object>(value: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as Partial<T>;

/** Returns the request for the settings that one modify call changes. */
function settingChanges(
  live: LiveGroup,
  liveSettings: Params,
  patch: object,
  params: Params,
): Partial<ModifyReplicationGroupInput> {
  const current = live.UserGroupIds ?? [];
  const wanted = params.UserGroupIds ?? [];
  const added = wanted.filter((id) => !current.includes(id));
  const removed = current.filter((id) => !wanted.includes(id));
  return {
    ...changedSettings(SETTINGS, patch, params, liveSettings),
    ...topicChange(patch, params.NotificationTopicArn),
    // ElastiCache needs the mode in the request that turns encryption on.
    ...(("TransitEncryptionEnabled" in patch ||
      "TransitEncryptionMode" in patch) &&
      definedOf({
        TransitEncryptionEnabled: params.TransitEncryptionEnabled,
        TransitEncryptionMode: params.TransitEncryptionMode,
      })),
    ...("UserGroupIds" in patch && {
      ...(added.length > 0 && { UserGroupIdsToAdd: added }),
      ...(removed.length > 0 && { UserGroupIdsToRemove: removed }),
    }),
    ...("LogDeliveryConfigurations" in patch &&
      params.LogDeliveryConfigurations && {
        LogDeliveryConfigurations: logChanges(
          params.LogDeliveryConfigurations,
          live.LogDeliveryConfigurations,
        ),
      }),
  };
}

/** What ElastiCache refuses. An unknown value matches none of the checks. */
function invalidSettings(params: Params): string | undefined {
  const shards: unknown = params.NumNodeGroups;
  const failover = params.AutomaticFailoverEnabled;
  if (params.ClusterMode === "enabled") {
    if (failover === undefined || failover === false) {
      return "A replication group in cluster mode needs automatic failover. Set AutomaticFailoverEnabled to true.";
    }
  } else if (
    ["disabled", "compatible"].includes(params.ClusterMode) &&
    typeof shards === "number" &&
    shards > 1
  ) {
    return `A replication group has one shard when ClusterMode is ${params.ClusterMode}. Set NumNodeGroups to 1.`;
  } else if (
    ["disabled", "compatible"].includes(params.ClusterMode) &&
    failover === true &&
    params.ReplicasPerNodeGroup === 0
  ) {
    return "Automatic failover needs a replica. Set ReplicasPerNodeGroup to 1 or more.";
  }
  const encrypted = params.TransitEncryptionEnabled;
  if (encrypted !== undefined && encrypted !== false) return undefined;
  if (params.AuthToken !== undefined) {
    return "An AUTH token needs encryption in transit. Set TransitEncryptionEnabled to true.";
  }
  return undefined;
}

const clusterMode = (live: LiveGroup): Params["ClusterMode"] =>
  live.ClusterMode ?? (live.ClusterEnabled ? "enabled" : "disabled");

/**
 * Why deploy doesn't make a change. This compares with the live group, so that
 * deploy accepts a change that someone made in ElastiCache before.
 */
function unsafeChange(
  live: LiveGroup,
  patch: object,
  params: Params,
): string | undefined {
  const shards = shardsOf(live).length;
  const { NumNodeGroups = 1, ClusterMode, AuthToken } = params;
  if ("NumNodeGroups" in patch && NumNodeGroups < shards) {
    return `It has ${shards} shards, and deploy doesn't remove shards, because that can lose data. Set NumNodeGroups to ${shards}, or remove the shards in ElastiCache first.`;
  }
  const mode = clusterMode(live);
  if ("ClusterMode" in patch && mode !== ClusterMode) {
    if (mode === "disabled" && ClusterMode === "enabled") {
      return "ElastiCache can't change ClusterMode from disabled to enabled at once. Deploy compatible, move the clients to cluster-aware connections, then deploy enabled.";
    }
    if (mode === "enabled") {
      return `Deploy doesn't change ClusterMode from enabled to ${ClusterMode}. Set it back, or declare another replication group.`;
    }
  }
  if (
    "TransitEncryptionEnabled" in patch &&
    params.TransitEncryptionEnabled &&
    !live.TransitEncryptionEnabled &&
    params.TransitEncryptionMode !== "preferred"
  ) {
    return "To turn on encryption in transit, deploy TransitEncryptionMode preferred first. Change it to required after the clients use encryption.";
  }
  // The patch has no value for a token that config no longer sets.
  if ("AuthToken" in patch && AuthToken === undefined) {
    return live.AuthTokenEnabled
      ? "Deploy doesn't remove an AUTH token, because clients without a token could then connect. Add AuthToken again, or turn the token off in ElastiCache first."
      : undefined;
  }
  return "AuthTokenUpdateStrategy" in patch &&
    params.AuthTokenUpdateStrategy === "SET" &&
    AuthToken === undefined
    ? "Deploy uses AuthTokenUpdateStrategy only when it sends a token. To end a rotation with SET, also change the version of the credential source of AuthToken, so that deploy sends the token again."
    : undefined;
}
