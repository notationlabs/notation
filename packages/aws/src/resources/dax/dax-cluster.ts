// Checking level: standard
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeClustersOutput } from "@notation/blueprints-aws-dax";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings } from "src/resources/utils/settings";
import {
  allTags,
  replaceTags,
  tagList,
  tagsOfList,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { daxClient } from "./client";
import { DAXParameterGroup } from "./dax-parameter-group";
import { DAXSubnetGroup } from "./dax-subnet-group";

const values = (
  await optionalPackage(
    "dax",
    () => import("@notation/blueprints-aws-dax/cluster"),
  )
).values;

const time = "([01]\\d|2[0-3]):[0-5]\\d";
const day = "(mon|tue|wed|thu|fri|sat|sun)";

/** DAX stores names in lowercase, so another form would never match. */
const lowercaseName = v.pipe(
  v.string(),
  v.regex(/^[^A-Z]+$/, "Expected lowercase, as DAX stores the name"),
);

export type DAXClusterUpdateParams = {
  ReplicationFactor: number;
  SecurityGroupIds: string[];
  Description?: string;
  PreferredMaintenanceWindow?: string;
  NotificationTopicArn?: string;
  ParameterGroupName?: string;
  Tags?: Tags;
};

export type DAXClusterCreateParams = {
  ClusterName: string;
  NodeType: string;
  IamRoleArn: string;
  SubnetGroupName?: string;
  SSESpecification?: { Enabled: boolean };
  ClusterEndpointEncryptionType?: (typeof values.ClusterEndpointEncryptionType)[number];
  NetworkType?: (typeof values.NetworkType)[number];
} & DAXClusterUpdateParams;

export type DAXClusterSchema = {
  Key: { ClusterName: string };
  CreateParams: DAXClusterCreateParams;
  UpdateParams: DAXClusterUpdateParams;
  ReadResult: {
    ClusterArn: string;
    Endpoint?: string;
    Port?: number;
    URL?: string;
  };
};

const daxCluster = resource<DAXClusterSchema>({
  type: "aws/dax/DAXCluster",
  provider: "@notation/aws/resources/dax",
  deletes: "cached items",
  requireCreateResult: true,
  // DAX refuses to delete a group that a cluster uses, and the nodes use the
  // security groups.
  blocksDeleteOf: [
    DAXSubnetGroup.type,
    DAXParameterGroup.type,
    "aws/ec2/EC2SecurityGroup",
  ],
});

const fixedParam = (name: string) => () =>
  `DAX uses ${name} only when it creates the cluster, and a new cluster has another endpoint and an empty cache. Set ${name} back, or declare another cluster with its own ID and name.`;

const daxClusterSchema = daxCluster.defineSchema({
  ClusterName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.maxLength(20),
      v.regex(
        /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/,
        "Expected lowercase letters, digits and single hyphens, starting with a letter",
      ),
    ),
    rejectReplace: fixedParam("ClusterName"),
  },
  /** Such as `dax.t3.small`. */
  NodeType: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
    rejectReplace: fixedParam("NodeType"),
  },
  /** The number of nodes. AWS recommends at least 3 for production. */
  ReplicationFactor: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(11)),
  },
  /** The role that DAX uses to read and write your tables. */
  IamRoleArn: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
    rejectReplace: fixedParam("IamRoleArn"),
  },
  /** The security groups that say who can connect. */
  SecurityGroupIds: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.array(v.string()), v.minLength(1)),
  },
  SubnetGroupName: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: lowercaseName,
    rejectReplace: fixedParam("SubnetGroupName"),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** In UTC and lowercase, such as `sun:05:00-sun:06:00`. */
  PreferredMaintenanceWindow: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.regex(
        new RegExp(`^${day}:${time}-${day}:${time}$`),
        "Expected a weekly window in UTC, in lowercase, such as sun:05:00-sun:06:00",
      ),
    ),
  },
  /** The SNS topic that gets messages about the cluster. */
  NotificationTopicArn: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  ParameterGroupName: {
    propertyType: "param",
    presence: "optional",
    value: lowercaseName,
  },
  /** Encryption of the data on the nodes' disks. */
  SSESpecification: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.strictObject({ Enabled: v.boolean() }),
    rejectReplace: fixedParam("SSESpecification"),
  },
  /** `TLS` encrypts the connections of clients. DAX uses `NONE` by default. */
  ClusterEndpointEncryptionType: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.ClusterEndpointEncryptionType),
    rejectReplace: fixedParam("ClusterEndpointEncryptionType"),
  },
  NetworkType: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.NetworkType),
    rejectReplace: fixedParam("NetworkType"),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
    default: {},
  },
  ClusterArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The host name that clients use to find the nodes. */
  Endpoint: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  Port: { propertyType: "computed", presence: "optional", value: v.number() },
  /** The address for clients, such as `dax://…`. */
  URL: { propertyType: "computed", presence: "optional", value: v.string() },
} as const);

/**
 * A cache for DynamoDB tables. Create fails when a cluster has the name, and
 * deploy doesn't take it over.
 *
 * Follows the blueprint `aws/dax/cluster` at version 1.0.0.
 */
export const DAXCluster = daxClusterSchema.defineOperations({
  create: async (params) => {
    const { ClusterName } = params;
    if (await findCluster(ClusterName)) {
      throw new Error(
        `Refusing to take over an existing DAX cluster named ${ClusterName}. Choose another name, or delete the cluster if it is yours and nothing uses it.`,
      );
    }
    const dax = daxClient();
    try {
      await dax.createCluster({
        ...params,
        Tags: tagList(params.Tags, "Key", "Value"),
      });
    } catch (error) {
      const known = matchError(error, dax.createCluster);
      // Deploy takes over a resource that is reported as existing.
      if (known?.kind === "already exists") throw error;
      if (
        known?.kind === "invalid input" &&
        (error as Error).message.startsWith("No permission to assume role")
      ) {
        // DAX can't assume a new role for some seconds. It gives the same error
        // for a role with a wrong trust policy, so deploy gives up after a while.
        throw new ResourceOperationPendingError(
          "Waiting for DAX to accept the role",
          {
            retryAfterMs: 2_000,
            cause: error,
            advice: "Check that dax.amazonaws.com can assume the role.",
            // Without a callback context, because that would tell the engine
            // that the cluster may exist.
          },
        );
      }
      throw mapToStandardCreateError(error, { known });
    }
  },

  // The params that can't change are left out.
  read: async ({ ClusterName }, context, params) => {
    const live = await readCluster(ClusterName);
    checkState(
      `the cluster ${ClusterName}`,
      live.Status,
      { changing: CHANGING, failed: [] },
      context,
    );
    const { ClusterDiscoveryEndpoint: endpoint } = live;
    return {
      ClusterName,
      ...settingsOf(live, params),
      ReplicationFactor: live.TotalNodes,
      Tags: await readTags(live.ClusterArn),
      ClusterArn: live.ClusterArn,
      Endpoint: endpoint?.Address,
      Port: endpoint?.Port,
      URL: endpoint?.URL,
    };
  },

  update: async ({ ClusterName }, patch, params, _state, context) =>
    keepContext(context, async () => {
      const dax = daxClient();
      const live = await readCluster(ClusterName);
      checkState(
        `the cluster ${ClusterName}`,
        live.Status,
        { changing: CHANGING, failed: [] },
        context,
      );
      const made = (context?.made ?? []) as string[];
      const change = async (name: string, send: () => Promise<unknown>) => {
        try {
          await send();
        } catch (error) {
          throw (
            waitIfBusy(ClusterName, context, error) ?? mapToStandardError(error)
          );
        }
        throw waiting(
          `DAX to update ${name} of the cluster ${ClusterName}`,
          context,
          { made: [...made, name], refusals: 0 },
        );
      };
      if (
        SETTINGS.some((name) => name in patch) &&
        !made.includes("the settings")
      ) {
        await change("the settings", () =>
          dax.updateCluster({
            ClusterName,
            // Without these, DAX assigns the default security group of the
            // VPC, and can choose another window.
            SecurityGroupIds: params.SecurityGroupIds,
            PreferredMaintenanceWindow:
              params.PreferredMaintenanceWindow ??
              live.PreferredMaintenanceWindow,
            ...("Description" in patch && { Description: params.Description }),
            ...("ParameterGroupName" in patch && {
              ParameterGroupName: params.ParameterGroupName,
            }),
            ...("NotificationTopicArn" in patch &&
              (params.NotificationTopicArn
                ? {
                    NotificationTopicArn: params.NotificationTopicArn,
                    NotificationTopicStatus: "active",
                  }
                : { NotificationTopicStatus: "inactive" })),
          }),
        );
      }
      const NewReplicationFactor = params.ReplicationFactor;
      if (
        live.TotalNodes !== NewReplicationFactor &&
        !made.includes("the number of nodes")
      ) {
        const request = { ClusterName, NewReplicationFactor };
        await change("the number of nodes", () =>
          NewReplicationFactor > live.TotalNodes
            ? dax.increaseReplicationFactor(request)
            : dax.decreaseReplicationFactor(request),
        );
      }
      if (!("Tags" in patch)) return;
      const ResourceName = tagTarget(live.ClusterArn, "ClusterArn");
      const current = await readTags(ResourceName);
      try {
        await replaceTags(current, params.Tags ?? {}, {
          untag: (TagKeys) => dax.untagResource({ ResourceName, TagKeys }),
          tag: (tags) =>
            dax.tagResource({
              ResourceName,
              Tags: tagList(tags, "Key", "Value") ?? [],
            }),
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    }),

  delete: async ({ ClusterName }, _state, context) =>
    keepContext(context, async () => {
      const live = await findCluster(ClusterName);
      if (!live) return;
      const waits = Number(context?.waits ?? 0);
      const deletedAt = context?.deletedAt;
      if (live.Status === "deleting" || deletedAt !== undefined) {
        if (
          live.Status !== "deleting" &&
          waits - Number(deletedAt) > STALE_READS
        ) {
          throw new Error(
            `DAX accepted the delete of the cluster ${ClusterName}, but the cluster is ${live.Status}. Check it in the DAX console before you try again.`,
          );
        }
        throw waiting(`DAX to delete the cluster ${ClusterName}`, context, {
          deletedAt: deletedAt ?? waits,
        });
      }
      if (CHANGING.includes(live.Status)) {
        throw waiting(
          `the cluster ${ClusterName}, which is ${live.Status}`,
          context,
        );
      }
      const dax = daxClient();
      try {
        await dax.deleteCluster({ ClusterName });
      } catch (error) {
        const known = matchError(error, dax.deleteCluster);
        if (known?.code === "ClusterNotFoundFault") return;
        throw (
          waitIfBusy(ClusterName, context, error) ??
          mapToStandardError(error, { known })
        );
      }
      throw waiting(`DAX to delete the cluster ${ClusterName}`, context, {
        deletedAt: waits,
      });
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this DAXCluster would change its endpoint and empty the cache.";
    }
    if (!desired) return undefined;
    for (const name of ["Description", "ParameterGroupName"] as const) {
      if (isUnknownAfterApply(desired[name])) continue;
      if (previous[name] !== undefined && desired[name] === undefined) {
        return `DAX keeps ${name} when your code leaves it out. Set it to ${name === "Description" ? "another text" : '"default.dax.1.0"'} instead of removing it.`;
      }
    }
    return undefined;
  },
});

export type DAXClusterInstance = InstanceType<typeof DAXCluster>;

type Params = DAXClusterCreateParams;
type LiveCluster = DescribeClustersOutput["Clusters"][number];

/** The params that UpdateCluster changes. */
const SETTINGS = [
  "SecurityGroupIds",
  "Description",
  "PreferredMaintenanceWindow",
  "NotificationTopicArn",
  "ParameterGroupName",
] as const;

const CHANGING = ["creating", "modifying", "deleting"];

/** How often a cluster can look unchanged after the call that deletes it. */
const STALE_READS = 3;

/** How often deploy sends a change again that DAX refuses as busy. */
const BUSY_RETRIES = 5;

/** DAX can refuse a change for a moment after the cluster looks available. */
function waitIfBusy(
  name: string,
  context: ResourceOperationContext | undefined,
  error: unknown,
): Error | undefined {
  const refusals = Number(context?.refusals ?? 0);
  return matchError(error)?.code === "InvalidClusterStateFault" &&
    refusals < BUSY_RETRIES
    ? waiting(`the cluster ${name} to accept a change`, context, {
        refusals: refusals + 1,
      })
    : undefined;
}

/** Returns the live settings that config has. DAX chooses some of the others. */
function settingsOf(live: LiveCluster, params: Params | undefined) {
  const topic = live.NotificationConfiguration;
  return observedSettings<Partial<Params>>(
    SETTINGS,
    {
      SecurityGroupIds: (live.SecurityGroups ?? []).map(
        (group) => group.SecurityGroupIdentifier,
      ) as string[],
      PreferredMaintenanceWindow: live.PreferredMaintenanceWindow,
      ParameterGroupName: live.ParameterGroup?.ParameterGroupName,
      Description: live.Description,
      // An inactive topic gets no messages.
      NotificationTopicArn:
        topic?.TopicStatus === "inactive" ? undefined : topic?.TopicArn,
    },
    params,
  );
}

/** Returns undefined if the cluster doesn't exist. */
async function findCluster(
  ClusterName: string,
): Promise<LiveCluster | undefined> {
  const dax = daxClient();
  try {
    return await findEntry(
      async (NextToken) => {
        const page = await dax.describeClusters({
          ClusterNames: [ClusterName],
          NextToken,
        });
        return { entries: page.Clusters, next: page.NextToken };
      },
      (entry) => [entry.ClusterName],
      [ClusterName],
    );
  } catch (error) {
    const known = matchError(error, dax.describeClusters);
    // A missing service-linked role is "not found" too, and says nothing
    // about the cluster.
    if (known?.code === "ClusterNotFoundFault") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function readCluster(ClusterName: string): Promise<LiveCluster> {
  const live = await findCluster(ClusterName);
  if (!live) throw new ResourceNotFoundError("DAXCluster was not found");
  return live;
}

async function readTags(ResourceName: string): Promise<Tags> {
  const dax = daxClient();
  try {
    return await allTags(async (NextToken) => {
      const page = await dax.listTags({ ResourceName, NextToken });
      return {
        tags: tagsOfList(page.Tags, "Key", "Value"),
        next: page.NextToken,
      };
    });
  } catch (error) {
    throw mapToStandardError(error, { known: matchError(error, dax.listTags) });
  }
}
