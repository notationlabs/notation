// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateNodegroupInput,
  DescribeNodegroupOutput,
  UpdateNodegroupConfigInput,
  UpdateNodegroupVersionInput,
} from "@notation/blueprints-aws-eks";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import { tagMap, tagsOfMap, type Tags } from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { eksClient } from "./client";
import {
  checkUpdate,
  compareVersions,
  deletePart,
  healthOf,
  kubernetesVersion,
  observedVersion,
  sendUpdate,
  whole,
  writeTags,
  type Context,
  type Send,
} from "./shared";

const values = (
  await optionalPackage(
    "eks",
    () => import("@notation/blueprints-aws-eks/node-group"),
  )
).values;

const text = v.pipe(v.string(), v.minLength(1));
const percentage = whole(1, 100);

const settings = {
  ScalingConfig: v.strictObject({
    minSize: whole(0),
    maxSize: whole(1),
    desiredSize: v.optional(whole(0)),
  }),
  RemoteAccess: v.strictObject({
    ec2SshKey: text,
    // Without a group, EKS opens the SSH port of the nodes to the internet.
    sourceSecurityGroups: v.pipe(v.array(text), v.minLength(1)),
  }),
  Taints: v.pipe(
    v.array(
      v.strictObject({
        key: v.pipe(v.string(), v.minLength(1), v.maxLength(63)),
        value: v.optional(v.pipe(v.string(), v.maxLength(63))),
        effect: v.picklist(values["taints[].effect"]),
      }),
    ),
    v.check(
      (taints) =>
        new Set(taints.map(({ key, effect }) => `${effect} ${key}`)).size ===
        taints.length,
      "Expected each key at most once for an effect",
    ),
  ),
  LaunchTemplate: v.pipe(
    v.strictObject({
      id: v.optional(text),
      name: v.optional(text),
      // EKS returns the number, so `$Latest` would never match.
      version: v.pipe(
        v.string(),
        v.regex(/^\d+$/, 'Expected the number of a version, such as "3"'),
      ),
    }),
    v.check(
      ({ id, name }) => (id === undefined) !== (name === undefined),
      "Expected either an id or a name",
    ),
  ),
  UpdateConfig: v.pipe(
    v.strictObject({
      maxUnavailable: v.optional(whole(1)),
      maxUnavailablePercentage: v.optional(percentage),
      updateStrategy: v.optional(
        v.picklist(values["updateConfig.updateStrategy"]),
      ),
    }),
    v.check(
      (config) =>
        (config.maxUnavailable === undefined) !==
        (config.maxUnavailablePercentage === undefined),
      "Expected either maxUnavailable or maxUnavailablePercentage",
    ),
  ),
  NodeRepairConfig: v.pipe(
    v.strictObject({
      enabled: v.boolean(),
      maxUnhealthyNodeThresholdCount: v.optional(whole(1)),
      maxUnhealthyNodeThresholdPercentage: v.optional(percentage),
      maxParallelNodesRepairedCount: v.optional(whole(1)),
      maxParallelNodesRepairedPercentage: v.optional(percentage),
      nodeRepairConfigOverrides: v.optional(
        v.array(
          v.strictObject({
            nodeMonitoringCondition: text,
            nodeUnhealthyReason: text,
            minRepairWaitTimeMins: whole(1),
            repairAction: v.picklist(
              values[
                "nodeRepairConfig.nodeRepairConfigOverrides[].repairAction"
              ],
            ),
          }),
        ),
      ),
    }),
    v.check(
      (config) =>
        (config.maxUnhealthyNodeThresholdCount === undefined ||
          config.maxUnhealthyNodeThresholdPercentage === undefined) &&
        (config.maxParallelNodesRepairedCount === undefined ||
          config.maxParallelNodesRepairedPercentage === undefined),
      "Expected each limit as a count or as a percentage, not both",
    ),
  ),
  WarmPoolConfig: v.strictObject({
    enabled: v.boolean(),
    minSize: v.optional(whole(0)),
    maxGroupPreparedCapacity: v.optional(whole(0)),
    poolState: v.optional(v.picklist(values["warmPoolConfig.poolState"])),
    reuseOnScaleIn: v.optional(v.boolean()),
  }),
};

type Setting<Name extends keyof typeof settings> = v.InferOutput<
  (typeof settings)[Name]
>;
type Taint = Setting<"Taints">[number];

export type EKSNodegroupKey = { ClusterName: string; NodegroupName: string };

export type EKSNodegroupUpdateParams = {
  ScalingConfig: Setting<"ScalingConfig">;
  Version?: string;
  ReleaseVersion?: string;
  LaunchTemplate?: Setting<"LaunchTemplate">;
  Labels?: Record<string, string>;
  Taints?: Setting<"Taints">;
  UpdateConfig?: Setting<"UpdateConfig">;
  NodeRepairConfig?: Setting<"NodeRepairConfig">;
  WarmPoolConfig?: Setting<"WarmPoolConfig">;
  Tags?: Tags;
};

export type EKSNodegroupCreateParams = EKSNodegroupKey &
  EKSNodegroupUpdateParams & {
    NodeRole: string;
    Subnets: string[];
    InstanceTypes?: string[];
    AmiType?: (typeof values)["amiType"][number];
    CapacityType?: (typeof values)["capacityType"][number];
    DiskSize?: number;
    RemoteAccess?: Setting<"RemoteAccess">;
  };

export type EKSNodegroupSchema = {
  Key: EKSNodegroupKey;
  CreateParams: EKSNodegroupCreateParams;
  UpdateParams: EKSNodegroupUpdateParams;
  ReadResult: {
    NodegroupArn: string;
    AutoScalingGroupNames: string[];
    RemoteAccessSecurityGroupId?: string;
  };
};

const eksNodegroup = resource<EKSNodegroupSchema>({
  type: "aws/eks/EKSNodegroup",
  provider: "@notation/aws/resources/eks",
  deletes: "nodes and the data on their disks",
  requireCreateResult: true,
  untested: true,
  // EKS refuses to delete a cluster with node groups. EC2 refuses to delete
  // the subnet of a node, and a group that the rules of another one name.
  blocksDeleteOf: [
    "aws/eks/EKSCluster",
    "aws/ec2/EC2Subnet",
    "aws/ec2/EC2SecurityGroup",
  ],
});

const fixedParam = (name: string) => () =>
  `EKS uses ${name} only when it creates the node group, and a new group would delete the nodes of this one. Set ${name} back, or declare another node group with its own ID and name, move the pods to it, and then remove this one.`;

const fixed = <const Name extends string, Value>(
  name: Name,
  value: v.GenericSchema<Value>,
) =>
  ({
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value,
    rejectReplace: fixedParam(name),
  }) as const;

const eksNodegroupSchema = eksNodegroup.defineSchema({
  ClusterName: {
    propertyType: "param",
    presence: "required",
    secondaryKey: true,
    immutable: true,
    value: text,
    rejectReplace: fixedParam("ClusterName"),
  },
  NodegroupName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: text,
    rejectReplace: fixedParam("NodegroupName"),
  },
  /** The IAM role of the nodes. */
  NodeRole: { ...fixed("NodeRole", text), presence: "required" },
  Subnets: {
    ...fixed("Subnets", v.pipe(v.array(text), v.minLength(1))),
    presence: "required",
  },
  /**
   * The number of nodes. Deploy changes the live number only when you change
   * `desiredSize`, or when the number is outside of the limits.
   */
  ScalingConfig: {
    propertyType: "param",
    presence: "required",
    value: settings.ScalingConfig,
  },
  InstanceTypes: fixed("InstanceTypes", v.pipe(v.array(text), v.minLength(1))),
  AmiType: fixed("AmiType", v.picklist(values.amiType)),
  CapacityType: fixed("CapacityType", v.picklist(values.capacityType)),
  /** The size of the root disk of each node, in GiB. */
  DiskSize: fixed("DiskSize", whole(1)),
  /** SSH access to the nodes, only from the security groups. */
  RemoteAccess: fixed("RemoteAccess", settings.RemoteAccess),
  /**
   * The Kubernetes version of the nodes. Deploy ignores a newer version than
   * this. Without it, EKS uses the version of the cluster for new groups.
   */
  Version: {
    propertyType: "param",
    presence: "optional",
    value: kubernetesVersion,
  },
  /** The version of the AMI, such as `1.33.1-20250501`. */
  ReleaseVersion: {
    propertyType: "param",
    presence: "optional",
    value: text,
  },
  /** Only the version can change. */
  LaunchTemplate: {
    propertyType: "param",
    presence: "optional",
    value: settings.LaunchTemplate,
  },
  Labels: {
    propertyType: "param",
    presence: "optional",
    value: v.record(text, v.string()),
    default: {},
  },
  Taints: {
    propertyType: "param",
    presence: "optional",
    value: settings.Taints,
    default: [],
  },
  /** How many nodes an update can replace at the same time. */
  UpdateConfig: {
    propertyType: "param",
    presence: "optional",
    value: settings.UpdateConfig,
  },
  NodeRepairConfig: {
    propertyType: "param",
    presence: "optional",
    value: settings.NodeRepairConfig,
  },
  WarmPoolConfig: {
    propertyType: "param",
    presence: "optional",
    value: settings.WarmPoolConfig,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
    default: {},
  },
  NodegroupArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  /** The Auto Scaling groups that EKS made for the nodes. */
  AutoScalingGroupNames: {
    propertyType: "computed",
    presence: "required",
    value: v.array(v.string()),
  },
  /** The security group that EKS made for `RemoteAccess`. */
  RemoteAccessSecurityGroupId: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

const OBSERVED = [
  "ScalingConfig",
  "Version",
  "ReleaseVersion",
  "LaunchTemplate",
  "UpdateConfig",
  "NodeRepairConfig",
  "WarmPoolConfig",
] as const;

/**
 * Untested. Replacement is disabled. A group of EC2 instances that EKS runs as
 * nodes of a cluster. Create fails when the cluster has a group with the name,
 * and deploy doesn't take it over. Deploy never forces an update past a Pod
 * disruption budget.
 *
 * Follows the blueprint `aws/eks/node-group` at version 1.0.0.
 */
export const EKSNodegroup = eksNodegroupSchema.defineOperations({
  create: async (params) => {
    const problem = invalidSettings(params);
    if (problem) throw new Error(problem);
    if (await findGroup(params)) {
      throw new Error(
        `Refusing to take over an existing node group named ${params.NodegroupName} of the cluster ${params.ClusterName}. Choose another name.`,
      );
    }
    const eks = eksClient();
    try {
      await eks.createNodegroup(createRequest(params));
    } catch (error) {
      throw mapToStandardCreateError(error, {
        known: matchError(error, eks.createNodegroup),
      });
    }
  },

  // The params that can't change are left out.
  read: async (key, context, params) => {
    const live = await readGroup(key);
    checkSettled(live, context);
    return {
      ClusterName: key.ClusterName,
      NodegroupName: key.NodegroupName,
      ...observedSettings(OBSERVED, settingsOf(live, params), params),
      Labels: live.labels ?? {},
      Taints: observedTaints(live, params?.Taints),
      Tags: tagsOfMap(live.tags),
      NodegroupArn: live.nodegroupArn,
      AutoScalingGroupNames: (live.resources?.autoScalingGroups ?? []).map(
        ({ name }) => name,
      ),
      RemoteAccessSecurityGroupId:
        live.resources?.remoteAccessSecurityGroup || undefined,
    };
  },

  update: async (key, patch, params, state, context) =>
    keepContext(context, async () => {
      const target = {
        name: key.ClusterName,
        nodegroupName: key.NodegroupName,
      };
      // A group is active again after a failed update, so only the update
      // itself says whether it worked.
      if (typeof context?.updateId === "string") {
        await checkUpdate(target, context.updateId, context);
      }
      const live = await readGroup(key);
      checkSettled(live, context);
      const made = (context?.made ?? []) as string[];
      if (made.length === 0) {
        const unsafe =
          invalidSettings(params) ?? unsafeChange(live, patch, params, state);
        if (unsafe) throw new Error(`Can't update ${nameOf(key)}. ${unsafe}`);
      }
      // EKS makes one update at a time.
      for (const [name, send] of updates(live, patch, params, state)) {
        if (made.includes(name)) continue;
        const update = await sendUpdate(target, send, context);
        throw waiting(`EKS to update ${name} of ${nameOf(key)}`, context, {
          made: [...made, name],
          updateId: update?.id,
        });
      }
      if ("Tags" in patch) {
        await writeTags(live.nodegroupArn, live.tags, params.Tags);
      }
    }),

  delete: async (key, _state, context) =>
    deletePart(nameOf(key), context, {
      read: async () => {
        const live = await findGroup(key);
        return live && { status: live.status, health: healthOf(live) };
      },
      changing: CHANGING,
      remove: async () => {
        await eksClient().deleteNodegroup({
          clusterName: key.ClusterName,
          nodegroupName: key.NodegroupName,
        });
        return undefined;
      },
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this EKSNodegroup would delete its nodes and the data on their disks.";
    }
    if (!desired) return undefined;
    const before = previous.LaunchTemplate;
    const after = desired.LaunchTemplate;
    if (!isUnknownAfterApply(before) && !isUnknownAfterApply(after)) {
      const fixedMembers = (template: typeof before) => [
        template?.id,
        template?.name,
      ];
      const known = ![...fixedMembers(before), ...fixedMembers(after)].some(
        isUnknownAfterApply,
      );
      if (known && !sameValue(fixedMembers(before), fixedMembers(after))) {
        return fixedParam("LaunchTemplate, except for its version,")();
      }
    }
    for (const name of [
      "UpdateConfig",
      "NodeRepairConfig",
      "WarmPoolConfig",
    ] as const) {
      const removed = removedMember(
        withoutSwitched(previous[name], desired[name]),
        desired[name],
        name,
      );
      if (removed) {
        return `It isn't known whether EKS keeps ${removed} when an update leaves it out. Set ${removed} to the value that you want instead of removing it.`;
      }
    }
    return invalidSettings(desired);
  },
});

export type EKSNodegroupInstance = InstanceType<typeof EKSNodegroup>;

type Params = EKSNodegroupCreateParams;
type LiveGroup = DescribeNodegroupOutput["nodegroup"];
type Recorded = { [Name in keyof EKSNodegroupUpdateParams]?: unknown };

const CHANGING = ["CREATING", "UPDATING"];

/** Each limit can be a count or a percentage, and one replaces the other. */
const ALTERNATIVES = [
  ["maxUnavailable", "maxUnavailablePercentage"],
  ["maxUnhealthyNodeThresholdCount", "maxUnhealthyNodeThresholdPercentage"],
  ["maxParallelNodesRepairedCount", "maxParallelNodesRepairedPercentage"],
] as const;

const nameOf = (key: EKSNodegroupKey) =>
  `the node group ${key.NodegroupName} of the cluster ${key.ClusterName}`;

async function findGroup(key: EKSNodegroupKey): Promise<LiveGroup | undefined> {
  const eks = eksClient();
  try {
    const { nodegroup } = await eks.describeNodegroup({
      clusterName: key.ClusterName,
      nodegroupName: key.NodegroupName,
    });
    return nodegroup;
  } catch (error) {
    const known = matchError(error, eks.describeNodegroup);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function readGroup(key: EKSNodegroupKey): Promise<LiveGroup> {
  const live = await findGroup(key);
  if (!live) throw new ResourceNotFoundError("EKSNodegroup was not found");
  return live;
}

/** A degraded group is settled, so that deploy can repair its settings. */
function checkSettled(live: LiveGroup, context: Context): void {
  const group = nameOf({
    ClusterName: live.clusterName,
    NodegroupName: live.nodegroupName,
  });
  if (live.status === "CREATE_FAILED" || live.status === "DELETE_FAILED") {
    throw new Error(
      `EKS reports ${live.status} for ${group}. ${healthOf(live)}Fix the cause, delete the node group in EKS and deploy again.`,
    );
  }
  checkState(
    group,
    live.status,
    { changing: [...CHANGING, "DELETING"], failed: [] },
    context,
  );
}

/** Returns the live settings by the names of the params. */
const settingsOf = (live: LiveGroup, params: Params | undefined) =>
  ({
    // Cluster Autoscaler also changes the number of nodes, so a difference is
    // no change to undo.
    ScalingConfig: {
      ...live.scalingConfig,
      desiredSize: params
        ? params.ScalingConfig?.desiredSize
        : live.scalingConfig?.desiredSize,
    },
    Version: observedVersion(params?.Version, live.version),
    ReleaseVersion: observedRelease(
      params?.ReleaseVersion,
      live.releaseVersion,
    ),
    LaunchTemplate: live.launchTemplate,
    UpdateConfig: live.updateConfig,
    NodeRepairConfig: live.nodeRepairConfig,
    WarmPoolConfig: live.warmPoolConfig,
  }) as Partial<Params> as Params;

/**
 * Compares two AMI versions such as `1.33.1-20250501`. Returns undefined for
 * those of other systems, such as Bottlerocket, which have no date.
 */
function compareReleases(a: string, b: string): number | undefined {
  const parse = (release: string) =>
    /^(\d+)\.(\d+)\.(\d+)-(\d{8})$/.exec(release)?.slice(1).map(Number);
  const [left, right] = [parse(a), parse(b)];
  if (!left || !right) return undefined;
  const index = left.findIndex((part, i) => part !== right[i]);
  return index === -1 ? 0 : left[index]! - right[index]!;
}

/** Returns the release of config if the live one is the same or newer. */
const observedRelease = (
  wanted: string | undefined,
  live: string | undefined,
) =>
  wanted !== undefined &&
  live !== undefined &&
  (compareReleases(live, wanted) ?? -1) >= 0
    ? wanted
    : live;

// Different values of a key and effect are one taint, and no value is the same
// as an empty one.
const taintId = ({ key, effect }: Partial<Taint>) => `${effect} ${key}`;
const taintText = (taint: Partial<Taint>) =>
  `${taintId(taint)}=${taint.value ?? ""}`;

const liveTaints = (live: LiveGroup): Taint[] =>
  (live.taints ?? []).map(({ key, value, effect }) => ({
    key: key!,
    effect: effect!,
    ...(value ? { value } : {}),
  }));

/** Returns the taints of config if EKS has the same ones, in any order. */
function observedTaints(live: LiveGroup, wanted: Taint[] = []): Taint[] {
  const current = liveTaints(live);
  return sameValue(current.map(taintText).sort(), wanted.map(taintText).sort())
    ? wanted
    : current;
}

const createRequest = (params: Params): CreateNodegroupInput => ({
  clusterName: params.ClusterName,
  nodegroupName: params.NodegroupName,
  nodeRole: params.NodeRole,
  subnets: params.Subnets,
  scalingConfig: {
    ...params.ScalingConfig,
    desiredSize:
      params.ScalingConfig.desiredSize ?? params.ScalingConfig.minSize,
  },
  instanceTypes: params.InstanceTypes,
  amiType: params.AmiType,
  capacityType: params.CapacityType,
  diskSize: params.DiskSize,
  remoteAccess: params.RemoteAccess,
  version: params.Version,
  releaseVersion: params.ReleaseVersion,
  launchTemplate: params.LaunchTemplate,
  labels: tagMap(params.Labels),
  taints: params.Taints?.length ? params.Taints : undefined,
  updateConfig: params.UpdateConfig,
  nodeRepairConfig: params.NodeRepairConfig,
  warmPoolConfig: params.WarmPoolConfig,
  tags: tagMap(params.Tags),
});

/** Why the settings don't go together, as far as they are known. */
function invalidSettings(params: Partial<Params>): string | undefined {
  const scaling = params.ScalingConfig;
  const { minSize, maxSize, desiredSize } =
    scaling && !isUnknownAfterApply(scaling) ? scaling : {};
  const above = (a: unknown, b: unknown) =>
    typeof a === "number" && typeof b === "number" && a > b;
  if (
    above(minSize, maxSize) ||
    above(minSize, desiredSize) ||
    above(desiredSize, maxSize)
  ) {
    return "In ScalingConfig, desiredSize must be between minSize and maxSize.";
  }
  if (params.LaunchTemplate === undefined) return undefined;
  const extra = (["DiskSize", "RemoteAccess"] as const).find(
    (name) => params[name] !== undefined,
  );
  return (
    extra &&
    `A node group with a LaunchTemplate can't have ${extra}. Set it in the launch template.`
  );
}

/**
 * Returns the number of nodes to send with the limits. It is the live number,
 * unless config has a new one or the limits exclude it.
 */
function nodesToSend(
  live: LiveGroup,
  params: Params,
  recorded: Recorded,
): { nodes: number | undefined; fromConfig: boolean } {
  const { minSize, maxSize, desiredSize } = params.ScalingConfig;
  const current = live.scalingConfig?.desiredSize;
  const fromConfig =
    desiredSize !== undefined && desiredSize !== recordedSize(recorded);
  if (fromConfig || current === undefined) {
    return { nodes: desiredSize, fromConfig };
  }
  return { nodes: Math.min(Math.max(current, minSize), maxSize), fromConfig };
}

const recordedSize = (recorded: Recorded) =>
  (recorded.ScalingConfig as Setting<"ScalingConfig"> | undefined)?.desiredSize;

/**
 * Why deploy doesn't make a change. This compares with the live group, so that
 * deploy accepts a change that someone made in EKS before.
 */
function unsafeChange(
  live: LiveGroup,
  patch: object,
  params: Params,
  recorded: Recorded,
): string | undefined {
  const current = live.scalingConfig?.desiredSize;
  if ("ScalingConfig" in patch && current !== undefined) {
    const { nodes, fromConfig } = nodesToSend(live, params, recorded);
    // Only a lower number in config is a decision to stop nodes, and only for
    // the nodes that config knew of.
    const decided = fromConfig && current <= (recordedSize(recorded) ?? -1);
    if (nodes !== undefined && nodes < current && !decided) {
      return `It has ${current} nodes now, and ScalingConfig would leave ${nodes}. EKS can stop nodes without regard to Pod disruption budgets, so deploy doesn't remove nodes that something else added. Set desiredSize to ${current} and a maxSize of at least ${current}, deploy, and then lower them. Or scale the group down first.`;
    }
  }
  const older = (
    name: "Version" | "ReleaseVersion",
    compare: (a: string, b: string) => number | undefined,
  ) => {
    const wanted = params[name];
    const was = recorded[name] as string | undefined;
    const now = name === "Version" ? live.version : live.releaseVersion;
    return name in patch &&
      wanted !== undefined &&
      now !== undefined &&
      (compare(wanted, now) ?? 0) < 0 &&
      (was === undefined || (compare(wanted, was) ?? 0) < 0)
      ? `Its nodes have the ${name} ${now}, and EKS can't go back to ${wanted}. Set ${name} to ${now}.`
      : undefined;
  };
  const problem =
    older("Version", compareVersions) ??
    older("ReleaseVersion", compareReleases);
  if (problem) return problem;
  return live.amiType === "CUSTOM" && versionChanges(live, patch, params).ami
    ? "Its launch template has an AMI of your own, so EKS can't change Version or ReleaseVersion. Remove them, and change the version of LaunchTemplate."
    : undefined;
}

function versionChanges(live: LiveGroup, patch: object, params: Params) {
  const version =
    "Version" in patch &&
    params.Version !== undefined &&
    observedVersion(params.Version, live.version) !== params.Version;
  const release =
    "ReleaseVersion" in patch &&
    params.ReleaseVersion !== undefined &&
    observedRelease(params.ReleaseVersion, live.releaseVersion) !==
      params.ReleaseVersion;
  const template =
    "LaunchTemplate" in patch &&
    params.LaunchTemplate !== undefined &&
    params.LaunchTemplate.version !== live.launchTemplate?.version;
  return { version, release, template, ami: version || release };
}

/**
 * Returns the updates to make, in order. The settings come first, because
 * UpdateConfig also decides how EKS replaces the nodes for a new version.
 */
function updates(
  live: LiveGroup,
  patch: object,
  params: Params,
  recorded: Recorded,
): [name: string, send: Send][] {
  const eks = eksClient();
  const key = {
    clusterName: params.ClusterName,
    nodegroupName: params.NodegroupName,
  };
  const list: [string, Send][] = [];
  const config = configChanges(live, patch, params, recorded);
  if (Object.keys(config).length > 0) {
    list.push([
      "the settings",
      () => eks.updateNodegroupConfig({ ...key, ...config }),
    ]);
  }
  const version = versionRequest(live, patch, params);
  if (version) {
    list.push([
      "the version",
      () => eks.updateNodegroupVersion({ ...key, ...version }),
    ]);
  }
  return list;
}

function configChanges(
  live: LiveGroup,
  patch: object,
  params: Params,
  recorded: Recorded,
): Omit<UpdateNodegroupConfigInput, "clusterName" | "nodegroupName"> {
  const observed = observedSettings(OBSERVED, settingsOf(live, params), params);
  const changes = (name: (typeof OBSERVED)[number]) =>
    name in patch &&
    params[name] !== undefined &&
    !sameValue(params[name], observed[name]);

  const request: ReturnType<typeof configChanges> = {};
  if ("ScalingConfig" in patch) {
    const { minSize, maxSize } = params.ScalingConfig;
    const { nodes } = nodesToSend(live, params, recorded);
    const scalingConfig = { minSize, maxSize, desiredSize: nodes };
    if (!sameValue(scalingConfig, { ...live.scalingConfig })) {
      request.scalingConfig = scalingConfig;
    }
  }
  if ("Labels" in patch) {
    const wanted = params.Labels ?? {};
    const current = live.labels ?? {};
    const addOrUpdateLabels = Object.fromEntries(
      Object.entries(wanted).filter(([name, value]) => current[name] !== value),
    );
    const removeLabels = Object.keys(current).filter(
      (name) => !Object.hasOwn(wanted, name),
    );
    const labels = {
      ...(Object.keys(addOrUpdateLabels).length > 0 && { addOrUpdateLabels }),
      ...(removeLabels.length > 0 && { removeLabels }),
    };
    if (Object.keys(labels).length > 0) request.labels = labels;
  }
  if ("Taints" in patch) {
    const wanted = params.Taints ?? [];
    const current = liveTaints(live);
    const texts = new Set(current.map(taintText));
    const ids = new Set(wanted.map(taintId));
    // An empty value replaces the value of a taint that has none in config.
    const addOrUpdateTaints = wanted
      .filter((taint) => !texts.has(taintText(taint)))
      .map((taint) => ({ ...taint, value: taint.value ?? "" }));
    const removeTaints = current.filter((taint) => !ids.has(taintId(taint)));
    const taints = {
      ...(addOrUpdateTaints.length > 0 && { addOrUpdateTaints }),
      ...(removeTaints.length > 0 && { removeTaints }),
    };
    if (Object.keys(taints).length > 0) request.taints = taints;
  }
  // It isn't documented that EKS keeps what an update leaves out of an object,
  // so each has the live values of the members that config doesn't set.
  if (changes("UpdateConfig")) {
    request.updateConfig = {
      ...withoutSwitched(live.updateConfig, params.UpdateConfig),
      ...params.UpdateConfig,
    };
  }
  if (changes("NodeRepairConfig")) {
    request.nodeRepairConfig = {
      ...withoutSwitched(live.nodeRepairConfig, params.NodeRepairConfig),
      ...params.NodeRepairConfig,
    };
  }
  if (changes("WarmPoolConfig")) {
    request.warmPoolConfig = {
      ...live.warmPoolConfig,
      ...params.WarmPoolConfig,
    };
  }
  return request;
}

/**
 * Leaves out a count if `wanted` has the percentage in its place, and the
 * other way round.
 */
function withoutSwitched<T>(value: T, wanted: unknown): T {
  if (!value || !wanted || isUnknownAfterApply(value)) return value;
  const rest = { ...value } as Record<string, unknown>;
  const has = (name: string) =>
    (wanted as Record<string, unknown>)[name] !== undefined;
  for (const [count, share] of ALTERNATIVES) {
    if (has(share)) delete rest[count];
    if (has(count)) delete rest[share];
  }
  return rest as T;
}

/**
 * Returns the request for new nodes. It names every version, because EKS can
 * otherwise also upgrade what the request leaves out.
 */
function versionRequest(
  live: LiveGroup,
  patch: object,
  params: Params,
):
  | Omit<UpdateNodegroupVersionInput, "clusterName" | "nodegroupName">
  | undefined {
  const { version, template, ami } = versionChanges(live, patch, params);
  if (!ami && !template) return undefined;
  if (live.amiType !== "CUSTOM" && !live.version) {
    throw new Error(
      `EKS returned no version for ${nameOf(params)}, so an update could also upgrade its nodes. Check the group in the EKS console.`,
    );
  }
  const { id, name } = live.launchTemplate ?? {};
  return {
    // An AMI of your own has no version of EKS.
    ...(live.amiType !== "CUSTOM" && {
      version: version ? params.Version : live.version,
      // Without one, EKS takes the newest release of a new version.
      releaseVersion: ami ? params.ReleaseVersion : live.releaseVersion,
    }),
    ...(live.launchTemplate && {
      launchTemplate: {
        ...(id ? { id } : { name }),
        version: template
          ? params.LaunchTemplate?.version
          : live.launchTemplate.version,
      },
    }),
  };
}
