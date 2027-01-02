// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  isUnknownAfterApply,
} from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type {
  CreateClusterInput,
  UpdateClusterInput,
  DescribeClustersOutput,
} from "@notation/blueprints-aws-memorydb";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { memoryDBClient } from "src/resources/memorydb/client";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { waitingLong } from "src/resources/utils/wait-long";
import { findEntry } from "src/resources/utils/find-entry";
import {
  replaceTags,
  tagList,
  tagTarget,
  tagsOfList,
} from "src/resources/utils/tags";

const values = (
  await optionalPackage(
    "memorydb",
    () => import("@notation/blueprints-aws-memorydb/cluster"),
  )
).values;

export type MemoryDBClusterKey = {
  ClusterName: string;
};

export type MemoryDBClusterCreateParams = {
  ClusterName: string;
  NodeType: string;
  MultiRegionClusterName?: string;
  ParameterGroupName?: string;
  Description?: string;
  NumShards?: number;
  NumReplicasPerShard?: number;
  SubnetGroupName?: string;
  SecurityGroupIds?: Array<string>;
  MaintenanceWindow?: string;
  Port?: number;
  SnsTopicArn?: string;
  TLSEnabled?: boolean;
  KmsKeyId?: string;
  SnapshotArns?: Array<string>;
  SnapshotName?: string;
  SnapshotRetentionLimit?: number;
  Tags?: Record<string, string>;
  SnapshotWindow?: string;
  ACLName: string;
  Engine?: string;
  EngineVersion?: string;
  AutoMinorVersionUpgrade?: boolean;
  DataTiering?: boolean;
  NetworkType?: (typeof values)["NetworkType"][number];
  IpDiscovery?: (typeof values)["IpDiscovery"][number];
};

export type MemoryDBClusterUpdateParams = {
  NodeType: string;
  ParameterGroupName?: string;
  Description?: string;
  NumShards?: number;
  NumReplicasPerShard?: number;
  SecurityGroupIds?: Array<string>;
  MaintenanceWindow?: string;
  SnsTopicArn?: string;
  SnapshotRetentionLimit?: number;
  Tags?: Record<string, string>;
  SnapshotWindow?: string;
  ACLName: string;
  Engine?: string;
  EngineVersion?: string;
  IpDiscovery?: (typeof values)["IpDiscovery"][number];
};

export type MemoryDBClusterReadResult = {};

export type MemoryDBClusterSchema = {
  Key: MemoryDBClusterKey;
  CreateParams: MemoryDBClusterCreateParams;
  UpdateParams: MemoryDBClusterUpdateParams;
  ReadResult: MemoryDBClusterReadResult;
};

const memoryDBCluster = resource<MemoryDBClusterSchema>({
  type: "aws/memorydb/MemoryDBCluster",
  provider: "@notation/aws/resources/memorydb",
  deletes: "data and automatic snapshots",
  requireCreateResult: true,
});

const memoryDBClusterItems = {
  /** The name of the cluster. */
  ClusterName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(v.string(), v.regex(new RegExp("^[a-z](-?[a-z0-9])*$"))),
  },
  /** The compute and memory capacity of the nodes in the cluster. */
  NodeType: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** The name of the multi-Region cluster to be created. */
  MultiRegionClusterName: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** The name of the parameter group associated with the cluster. */
  ParameterGroupName: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** An optional description of the cluster. */
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /**
   * The number of shards the cluster will contain.
   *
   * Default: `1`.
   */
  NumShards: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer()),
  },
  /**
   * The number of replicas to apply to each shard.
   *
   * Default: `1`.
   */
  NumReplicasPerShard: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer()),
  },
  /** The name of the subnet group to be used for the cluster. */
  SubnetGroupName: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** A list of security group names to associate with this cluster. */
  SecurityGroupIds: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.string()),
  },
  /**
   * Specifies the weekly time range during which maintenance on the cluster is performed.
   *
   * Constraint: UTC weekly range ddd:hh24:mi-ddd:hh24:mi, at least 60 minutes.
   */
  MaintenanceWindow: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** The port number on which each of the nodes accepts connections. */
  Port: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.number(), v.integer()),
  },
  /** The Amazon Resource Name (ARN) of the Amazon Simple Notification Service (SNS) topic to which notifications are sent. */
  SnsTopicArn: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** A flag to enable in-transit encryption on the cluster. */
  TLSEnabled: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
  },
  /** The ID of the KMS key used to encrypt the cluster. */
  KmsKeyId: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** A list of Amazon Resource Names (ARN) that uniquely identify the RDB snapshot files stored in Amazon S3. */
  SnapshotArns: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.array(v.string()),
  },
  /** The name of a snapshot from which to restore data into the new cluster. */
  SnapshotName: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /**
   * The number of days for which MemoryDB retains automatic snapshots before deleting them.
   *
   * Constraint: 0–35 days.
   */
  SnapshotRetentionLimit: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer()),
  },
  /**
   * A list of tags to be added to this resource.
   *
   * Constraint: 0 to 200 entries
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /**
   * The daily time range (in UTC) during which MemoryDB begins taking a daily snapshot of your shard.
   *
   * Constraint: Daily time range hh:mm-hh:mm in UTC, at least 60 minutes.
   */
  SnapshotWindow: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /**
   * The name of the Access Control List to associate with the cluster.
   *
   * Constraint: at least 1 characters, matching ^[a-zA-Z][a-zA-Z0-9\-]*$
   */
  ACLName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** The name of the engine to be used for the cluster. */
  Engine: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** The version number of the Redis OSS engine to be used for the cluster. */
  EngineVersion: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** When set to true, the cluster will automatically receive minor engine version upgrades after launch. */
  AutoMinorVersionUpgrade: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
  },
  /** Enables data tiering. */
  DataTiering: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
  },
  /**
   * Specifies the IP address type for the cluster.
   *
   * Default: `ipv4`.
   */
  NetworkType: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    default: "ipv4",
    value: v.picklist(values.NetworkType),
  },
  /**
   * The mechanism for discovering IP addresses for the cluster discovery protocol.
   *
   * Default: `ipv4`.
   */
  IpDiscovery: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.IpDiscovery),
  },
} as const;

const createRequest = (
  params: MemoryDBClusterCreateParams,
): CreateClusterInput => ({
  ClusterName: params.ClusterName,
  NodeType: params.NodeType,
  MultiRegionClusterName: params.MultiRegionClusterName,
  ParameterGroupName: params.ParameterGroupName,
  Description: params.Description,
  NumShards: params.NumShards,
  NumReplicasPerShard: params.NumReplicasPerShard,
  SubnetGroupName: params.SubnetGroupName,
  SecurityGroupIds: params.SecurityGroupIds,
  MaintenanceWindow: params.MaintenanceWindow,
  Port: params.Port,
  SnsTopicArn: params.SnsTopicArn,
  TLSEnabled: params.TLSEnabled,
  KmsKeyId: params.KmsKeyId,
  SnapshotArns: params.SnapshotArns,
  SnapshotName: params.SnapshotName,
  SnapshotRetentionLimit: params.SnapshotRetentionLimit,
  SnapshotWindow: params.SnapshotWindow,
  ACLName: params.ACLName,
  Engine: params.Engine,
  EngineVersion: params.EngineVersion,
  AutoMinorVersionUpgrade: params.AutoMinorVersionUpgrade,
  DataTiering: params.DataTiering,
  NetworkType: params.NetworkType,
  IpDiscovery: params.IpDiscovery,
  Tags: tagList(params.Tags, "Key", "Value"),
});

/** The settings that AWS accepts together in one update, also if unchanged. */
const SETTINGS = [
  "Description",
  "SecurityGroupIds",
  "MaintenanceWindow",
  "SnsTopicArn",
  "SnapshotRetentionLimit",
  "SnapshotWindow",
] as const;

/** The params that AWS doesn't say how to remove. */
const KEPT = [
  ...SETTINGS,
  "ParameterGroupName",
  "NumShards",
  "NumReplicasPerShard",
  "Engine",
  "EngineVersion",
  "IpDiscovery",
] as const;

const keptMessage = (name: string) =>
  `AWS doesn't say how to remove ${name}. Set it to another value instead.`;

type Step = [name: string, request: Omit<UpdateClusterInput, "ClusterName">];

/**
 * Returns the updates that a change needs, in the order in which to send them.
 * AWS refuses a request that changes, for example, the ACL and the number of
 * replicas ("Multiple updates requested to the cluster"). It also refuses a
 * request with the ACL or the number of shards that the cluster already has.
 */
function updateSteps(
  patch: Partial<MemoryDBClusterUpdateParams>,
  params: MemoryDBClusterUpdateParams,
  live: LiveCluster,
): Step[] {
  const current: Partial<MemoryDBClusterUpdateParams> = readParams(live);
  const changed = (name: keyof MemoryDBClusterUpdateParams) =>
    name in patch &&
    params[name] !== undefined &&
    params[name] !== current[name];
  const pick = (names: readonly (keyof MemoryDBClusterUpdateParams)[]) =>
    Object.fromEntries(
      names.filter((name) => name in patch).map((name) => [name, params[name]]),
    );
  const engine = changed("Engine") || changed("EngineVersion");
  const steps: [needed: boolean, ...Step][] = [
    [SETTINGS.some((name) => name in patch), "the settings", pick(SETTINGS)],
    // A new engine version can need a parameter group of its own family.
    [
      engine,
      "the engine",
      pick(["Engine", "EngineVersion", "ParameterGroupName"]),
    ],
    [
      !engine && changed("ParameterGroupName"),
      "the parameter group",
      { ParameterGroupName: params.ParameterGroupName },
    ],
    [changed("ACLName"), "the ACL", { ACLName: params.ACLName }],
    [
      changed("IpDiscovery"),
      "the IP discovery",
      { IpDiscovery: params.IpDiscovery },
    ],
    [changed("NodeType"), "the node type", { NodeType: params.NodeType }],
    [
      changed("NumShards"),
      "the number of shards",
      { ShardConfiguration: { ShardCount: params.NumShards } },
    ],
    [
      changed("NumReplicasPerShard"),
      "the number of replicas",
      { ReplicaConfiguration: { ReplicaCount: params.NumReplicasPerShard } },
    ],
  ];
  return steps
    .filter(([needed]) => needed)
    .map(([, name, request]) => [name, request]);
}

/**
 * The states in which MemoryDB refuses a change or a delete. MemoryDB can take
 * a snapshot soon after `SnapshotRetentionLimit` is set.
 */
const BUSY = ["creating", "updating", "snapshotting"];

/** How often deploy sends a change again that MemoryDB refuses as busy. */
const BUSY_RETRIES = 5;

type LiveCluster = NonNullable<DescribeClustersOutput["Clusters"]>[number];

const keyRequest = (key: MemoryDBClusterKey) => ({
  ClusterName: key.ClusterName,
});

const replicasOf = (output: LiveCluster) => {
  const nodes = output.Shards?.[0]?.NumberOfNodes;
  return nodes === undefined ? undefined : nodes - 1;
};

const readParams = (output: LiveCluster) => ({
  NodeType: output.NodeType,
  ParameterGroupName: output.ParameterGroupName,
  Description: output.Description,
  NumShards: output.NumberOfShards,
  NumReplicasPerShard: replicasOf(output),
  MaintenanceWindow: output.MaintenanceWindow,
  SnsTopicArn: output.SnsTopicArn,
  SnapshotRetentionLimit: output.SnapshotRetentionLimit,
  SnapshotWindow: output.SnapshotWindow,
  ACLName: output.ACLName,
  Engine: output.Engine,
  EngineVersion: output.EngineVersion,
  IpDiscovery: output.IpDiscovery,
});

const readOutput = async (key: MemoryDBClusterKey) => {
  let output: LiveCluster | undefined;
  const memoryDB = memoryDBClient();
  try {
    output = await findEntry(
      async (token) => {
        const page = await memoryDB.describeClusters({
          ...keyRequest(key),
          ShowShardDetails: true,
          NextToken: token,
        });
        return { entries: page.Clusters, next: page.NextToken };
      },
      (entry) => [entry.Name],
      [key.ClusterName],
    );
  } catch (error) {
    const known = matchError(error, memoryDB.describeClusters);
    // A missing service-linked role is "not found" too, but the cluster can exist.
    if (known?.code !== "ClusterNotFoundFault") {
      throw mapToStandardError(error, { known });
    }
  }
  if (!output) {
    throw new ResourceNotFoundError("MemoryDBCluster was not found");
  }
  return output;
};

const readTags = async (target: string) => {
  const memoryDB = memoryDBClient();
  try {
    return await memoryDB
      .listTags({ ResourceArn: target })
      .then((output) => tagsOfList(output.TagList, "Key", "Value"));
  } catch (error) {
    const known = matchError(error, memoryDB.listTags);
    throw mapToStandardError(error, { known });
  }
};

/**
 * A regional MemoryDB cluster with shards, replicas and a cluster configuration
 * endpoint.
 *
 * Follows the blueprint `aws/memorydb/cluster` at version 1.0.0.
 */
export const MemoryDBCluster = memoryDBCluster
  .defineSchema(memoryDBClusterItems)
  .defineOperations({
    create: async (params) => {
      const existing = await readOutput(params).catch((error) => {
        if (ResourceNotFoundError.is(error)) return undefined;
        // The first cluster in an account creates this role.
        if (errorMetadata(error)?.code === "ServiceLinkedRoleNotFoundFault") {
          return undefined;
        }
        throw error;
      });
      if (existing) {
        throw new Error("Refusing to take over an existing MemoryDBCluster.");
      }
      const memoryDB = memoryDBClient();
      try {
        await memoryDB.createCluster(createRequest(params));
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key, context) => {
      const output = await readOutput(key);
      checkState(
        "MemoryDBCluster",
        output.Status,
        { changing: ["creating", "updating"], failed: ["restore-failed"] },
        context,
      );
      return {
        ...key,
        ...readParams(output),
        Tags: await readTags(tagTarget(output.ARN, "ARN")),
      };
    },

    update: async (key, patch, params, _state, context) =>
      keepContext(context, async () => {
        const kept = KEPT.find(
          (name) => name in patch && params[name] === undefined,
        );
        if (kept) throw new Error(keptMessage(kept));
        const memoryDB = memoryDBClient();
        if (Object.keys(patch).some((name) => name !== "Tags")) {
          const live = await readOutput(key);
          // All steps share one limit of attempts, and a step can take long.
          if (BUSY.includes(live.Status ?? "")) {
            throw waitingLong(
              `MemoryDBCluster, which is ${live.Status}`,
              context,
            );
          }
          const made = (context?.made ?? []) as string[];
          const step = updateSteps(patch, params, live).find(
            ([name]) => !made.includes(name),
          );
          if (step) {
            const [name, request] = step;
            try {
              await memoryDB.updateCluster({ ...keyRequest(key), ...request });
            } catch (error) {
              const known = matchError(error, memoryDB.updateCluster);
              const refusals = Number(context?.refusals ?? 0);
              if (
                known?.code === "InvalidClusterStateFault" &&
                refusals < BUSY_RETRIES
              ) {
                throw waiting("MemoryDBCluster to accept a change", context, {
                  refusals: refusals + 1,
                });
              }
              throw mapToStandardError(error, { known });
            }
            throw waitingLong(
              `the service to update ${name} of MemoryDBCluster`,
              context,
              { made: [...made, name], refusals: 0 },
            );
          }
        }
        if (!("Tags" in patch)) return;
        const output = await readOutput(key);
        const target = tagTarget(output.ARN, "ARN");
        const current = await readTags(target);
        try {
          await replaceTags(current, params.Tags ?? {}, {
            untag: (keys) =>
              memoryDB.untagResource({ ResourceArn: target, TagKeys: keys }),
            tag: (tags) =>
              memoryDB.tagResource({
                ResourceArn: target,
                Tags: tagList(tags, "Key", "Value") ?? [],
              }),
          });
        } catch (error) {
          throw mapToStandardError(error);
        }
      }),

    delete: async (key, _state, context) =>
      keepContext(context, async () => {
        const live = await readOutput(key).catch((error) => {
          if (ResourceNotFoundError.is(error)) return undefined;
          throw error;
        });
        if (!live) return;
        if (context?.deleting) {
          throw waiting("the service to delete MemoryDBCluster", context);
        }
        checkState(
          "MemoryDBCluster",
          live.Status,
          { changing: BUSY, failed: [] },
          context,
        );
        const memoryDB = memoryDBClient();
        try {
          await memoryDB.deleteCluster(keyRequest(key));
        } catch (error) {
          const known = matchError(error, memoryDB.deleteCluster);
          if (known?.code === "ClusterNotFoundFault") return;
          throw mapToStandardError(error, { known });
        }
        throw waiting("the service to delete MemoryDBCluster", context, {
          deleting: true,
        });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace)
        return "Replacing this MemoryDBCluster would delete its data and automatic snapshots.";
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const kept = KEPT.find(
        (name) => previous[name] !== undefined && desired[name] === undefined,
      );
      return kept && keptMessage(kept);
    },
  });

export type MemoryDBClusterInstance = InstanceType<typeof MemoryDBCluster>;
