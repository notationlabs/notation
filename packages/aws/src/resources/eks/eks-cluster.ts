// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateClusterInput,
  DescribeClusterOutput,
  UpdateClusterConfigInput,
} from "@notation/blueprints-aws-eks";
import type { Cluster } from "@notation/blueprints-aws-eks/cluster";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import {
  replaceTags,
  tagMap,
  tagsOfMap,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { eksClient } from "./client";

const values = (
  await optionalPackage(
    "eks",
    () => import("@notation/blueprints-aws-eks/cluster"),
  )
).values;

const kubernetesVersion = v.pipe(
  v.string(),
  v.regex(/^\d+\.\d+$/, 'Expected a version such as "1.33"'),
);
const enabled = v.strictObject({ enabled: v.boolean() });
const whole = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));
const cidrs = v.pipe(
  v.array(v.strictObject({ cidrs: v.array(v.string()) })),
  v.maxLength(1),
);

const settings = {
  ResourcesVpcConfig: v.strictObject({
    /** At least two subnets in different Availability Zones. */
    subnetIds: v.pipe(v.array(v.string()), v.minLength(2)),
    securityGroupIds: v.optional(v.array(v.string())),
    endpointPublicAccess: v.optional(v.boolean()),
    endpointPrivateAccess: v.optional(v.boolean()),
    publicAccessCidrs: v.optional(v.array(v.string())),
    controlPlaneEgressMode: v.optional(
      v.picklist(values["resourcesVpcConfig.controlPlaneEgressMode"]),
    ),
  }),
  KubernetesNetworkConfig: v.strictObject({
    /** Used only when EKS creates the cluster. */
    serviceIpv4Cidr: v.optional(v.string()),
    /** Used only when EKS creates the cluster. */
    ipFamily: v.optional(
      v.picklist(values["kubernetesNetworkConfig.ipFamily"]),
    ),
    /** A part of EKS Auto Mode. */
    elasticLoadBalancing: v.optional(
      v.strictObject({
        enabled: v.boolean(),
        gatewayApi: v.optional(
          v.strictObject({ crds: v.strictObject({ managed: v.boolean() }) }),
        ),
      }),
    ),
  }),
  EnabledLogTypes: v.array(
    v.picklist(values["logging.clusterLogging[].types"]),
  ),
  EncryptionConfig: v.pipe(
    v.array(
      v.strictObject({
        resources: v.array(v.string()),
        provider: v.strictObject({
          // EKS returns the ARN, so an alias would never match.
          keyArn: v.pipe(
            v.string(),
            v.regex(
              /^arn:[^:]+:kms:[^:]*:[^:]*:key\/.+$/,
              "Expected the ARN of a KMS key",
            ),
          ),
        }),
      }),
    ),
    v.maxLength(1),
  ),
  AccessConfig: v.strictObject({
    authenticationMode: v.picklist(values["accessConfig.authenticationMode"]),
    /** Used only when EKS creates the cluster. */
    bootstrapClusterCreatorAdminPermissions: v.optional(v.boolean()),
  }),
  UpgradePolicy: v.strictObject({
    supportType: v.picklist(values["upgradePolicy.supportType"]),
  }),
  ZonalShiftConfig: enabled,
  RemoteNetworkConfig: v.strictObject({
    remoteNodeNetworks: cidrs,
    remotePodNetworks: cidrs,
  }),
  ComputeConfig: v.strictObject({
    enabled: v.boolean(),
    nodePools: v.optional(v.array(v.string())),
    nodeRoleArn: v.optional(v.string()),
  }),
  StorageConfig: v.strictObject({ blockStorage: enabled }),
  ControlPlaneScalingConfig: v.strictObject({
    tier: v.picklist(values["controlPlaneScalingConfig.tier"]),
  }),
  KubeApiServerConfig: v.strictObject({
    eventTtl: v.optional(v.string()),
    serviceNodePortRange: v.optional(
      v.strictObject({ minPort: whole(1, 65_535), maxPort: whole(1, 65_535) }),
    ),
  }),
  KubeSchedulerConfig: v.strictObject({
    nodeResourcesFit: v.strictObject({
      scoringStrategy: v.strictObject({
        type: v.picklist(
          values["kubeSchedulerConfig.nodeResourcesFit.scoringStrategy.type"],
        ),
        resources: v.optional(
          v.array(v.strictObject({ name: v.string(), weight: whole(1, 100) })),
        ),
      }),
    }),
  }),
  KubeControllerManagerConfig: v.strictObject({
    podGcControllerConfig: v.optional(
      v.strictObject({ terminatedPodGcThreshold: whole(1, 1_000_000) }),
    ),
    horizontalPodAutoscalerControllerConfig: v.optional(
      v.strictObject({ horizontalPodAutoscalerSyncPeriod: v.string() }),
    ),
  }),
};

type Setting<Name extends keyof typeof settings> = v.InferOutput<
  (typeof settings)[Name]
>;

export type EKSClusterKey = { Name: string };

export type EKSClusterUpdateParams = {
  Version: string;
  ResourcesVpcConfig: Setting<"ResourcesVpcConfig">;
  DeletionProtection: boolean;
  KubernetesNetworkConfig?: Setting<"KubernetesNetworkConfig">;
  EnabledLogTypes?: Setting<"EnabledLogTypes">;
  EncryptionConfig?: Setting<"EncryptionConfig">;
  AccessConfig?: Setting<"AccessConfig">;
  UpgradePolicy?: Setting<"UpgradePolicy">;
  ZonalShiftConfig?: Setting<"ZonalShiftConfig">;
  RemoteNetworkConfig?: Setting<"RemoteNetworkConfig">;
  ComputeConfig?: Setting<"ComputeConfig">;
  StorageConfig?: Setting<"StorageConfig">;
  ControlPlaneScalingConfig?: Setting<"ControlPlaneScalingConfig">;
  KubeApiServerConfig?: Setting<"KubeApiServerConfig">;
  KubeSchedulerConfig?: Setting<"KubeSchedulerConfig">;
  KubeControllerManagerConfig?: Setting<"KubeControllerManagerConfig">;
  Tags?: Tags;
};

export type EKSClusterCreateParams = EKSClusterKey &
  EKSClusterUpdateParams & {
    RoleArn: string;
    BootstrapSelfManagedAddons?: boolean;
  };

export type EKSClusterSchema = {
  Key: EKSClusterKey;
  CreateParams: EKSClusterCreateParams;
  UpdateParams: EKSClusterUpdateParams;
  ReadResult: {
    Arn: string;
    Endpoint: string;
    CertificateAuthorityData: string;
    ClusterSecurityGroupId: string;
    VpcId: string;
    OidcIssuer: string;
  };
};

const eksCluster = resource<EKSClusterSchema>({
  type: "aws/eks/EKSCluster",
  provider: "@notation/aws/resources/eks",
  deletes: "Kubernetes objects",
  requireCreateResult: true,
  untested: true,
  // The network interfaces of the control plane use these.
  blocksDeleteOf: ["aws/ec2/EC2Subnet", "aws/ec2/EC2SecurityGroup"],
});

const fixedParam = (name: string) => () =>
  `EKS uses ${name} only when it creates the cluster, and a new cluster would lose everything in this one. Set ${name} back, or declare another cluster with its own ID and name.`;

const eksClusterSchema = eksCluster.defineSchema({
  Name: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.maxLength(100),
      v.regex(/^[0-9A-Za-z][A-Za-z0-9_-]*$/),
    ),
    rejectReplace: fixedParam("Name"),
  },
  /**
   * The Kubernetes version. Deploy upgrades by one minor version at a time. It
   * ignores a newer version than this, because EKS can install one.
   */
  Version: {
    propertyType: "param",
    presence: "required",
    value: kubernetesVersion,
  },
  /** The role that the control plane uses in your account. */
  RoleArn: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
    rejectReplace: fixedParam("RoleArn"),
  },
  ResourcesVpcConfig: {
    propertyType: "param",
    presence: "required",
    value: settings.ResourcesVpcConfig,
  },
  /** Deploy can't delete the cluster until you deploy `false`. */
  DeletionProtection: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  KubernetesNetworkConfig: {
    propertyType: "param",
    presence: "optional",
    value: settings.KubernetesNetworkConfig,
  },
  /** The control plane logs to send to CloudWatch Logs. */
  EnabledLogTypes: {
    propertyType: "param",
    presence: "optional",
    value: settings.EnabledLogTypes,
  },
  /** The KMS key for Kubernetes secrets. It can't change once it is set. */
  EncryptionConfig: {
    propertyType: "param",
    presence: "optional",
    value: settings.EncryptionConfig,
  },
  AccessConfig: {
    propertyType: "param",
    presence: "optional",
    value: settings.AccessConfig,
  },
  /** False leaves out the default VPC CNI, CoreDNS and kube-proxy add-ons. */
  BootstrapSelfManagedAddons: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
    rejectReplace: fixedParam("BootstrapSelfManagedAddons"),
  },
  UpgradePolicy: {
    propertyType: "param",
    presence: "optional",
    value: settings.UpgradePolicy,
  },
  ZonalShiftConfig: {
    propertyType: "param",
    presence: "optional",
    value: settings.ZonalShiftConfig,
  },
  /** The networks of EKS Hybrid Nodes. Two empty lists remove them. */
  RemoteNetworkConfig: {
    propertyType: "param",
    presence: "optional",
    value: settings.RemoteNetworkConfig,
  },
  /** A part of EKS Auto Mode. */
  ComputeConfig: {
    propertyType: "param",
    presence: "optional",
    value: settings.ComputeConfig,
  },
  /** A part of EKS Auto Mode. */
  StorageConfig: {
    propertyType: "param",
    presence: "optional",
    value: settings.StorageConfig,
  },
  ControlPlaneScalingConfig: {
    propertyType: "param",
    presence: "optional",
    value: settings.ControlPlaneScalingConfig,
  },
  KubeApiServerConfig: {
    propertyType: "param",
    presence: "optional",
    value: settings.KubeApiServerConfig,
  },
  KubeSchedulerConfig: {
    propertyType: "param",
    presence: "optional",
    value: settings.KubeSchedulerConfig,
  },
  KubeControllerManagerConfig: {
    propertyType: "param",
    presence: "optional",
    value: settings.KubeControllerManagerConfig,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
    default: {},
  },
  Arn: { propertyType: "computed", presence: "required", value: v.string() },
  /** The URL of the Kubernetes API server. */
  Endpoint: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  /** The certificate for connections to the API server, in Base64. */
  CertificateAuthorityData: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  /** The security group that EKS made for the cluster. */
  ClusterSecurityGroupId: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  VpcId: { propertyType: "computed", presence: "required", value: v.string() },
  /** The issuer URL for IAM roles of service accounts. */
  OidcIssuer: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

const OBSERVED = [
  "Version",
  "ResourcesVpcConfig",
  "DeletionProtection",
  "KubernetesNetworkConfig",
  "EnabledLogTypes",
  "EncryptionConfig",
  "AccessConfig",
  "UpgradePolicy",
  "ZonalShiftConfig",
  "RemoteNetworkConfig",
  "ComputeConfig",
  "StorageConfig",
  "ControlPlaneScalingConfig",
  "KubeApiServerConfig",
  "KubeSchedulerConfig",
  "KubeControllerManagerConfig",
] as const;

/**
 * Untested. Replacement is disabled. An AWS-managed Kubernetes control plane.
 * Create fails when a cluster has the name, and deploy doesn't take it over.
 * Deploy never turns off deletion protection to delete a cluster.
 *
 * Follows the blueprint `aws/eks/cluster` at version 1.0.0.
 */
export const EKSCluster = eksClusterSchema.defineOperations({
  create: async (params) => {
    if (await findCluster(params.Name)) {
      throw new Error(
        `Refusing to take over an existing EKS cluster named ${params.Name}. Choose another name.`,
      );
    }
    const eks = eksClient();
    try {
      await eks.createCluster(createRequest(params));
    } catch (error) {
      throw mapToStandardCreateError(error, {
        known: matchError(error, eks.createCluster),
      });
    }
  },

  // The params that can't change are left out.
  read: async ({ Name }, context, params) => {
    const live = await readCluster(Name);
    checkActive(live, context);
    return {
      Name,
      ...observedSettings(OBSERVED, settingsOf(live, params), params),
      Arn: live.arn,
      Endpoint: live.endpoint,
      CertificateAuthorityData: live.certificateAuthority?.data,
      ClusterSecurityGroupId: live.resourcesVpcConfig?.clusterSecurityGroupId,
      VpcId: live.resourcesVpcConfig?.vpcId,
      OidcIssuer: live.identity?.oidc?.issuer,
      Tags: tagsOfMap(live.tags),
    };
  },

  update: async ({ Name }, patch, params, state, context) =>
    keepContext(context, async () => {
      // A cluster is active again after a failed update, so only the update
      // itself says whether it worked.
      if (typeof context?.updateId === "string") {
        await checkUpdate(Name, context.updateId, context);
      }
      const live = await readCluster(Name);
      checkActive(live, context);
      const made = (context?.made ?? []) as string[];
      if (made.length === 0) {
        const unsafe = unsafeChange(live, patch, params, state.Version);
        if (unsafe)
          throw new Error(`Can't update the cluster ${Name}. ${unsafe}`);
      }
      // EKS makes one update at a time.
      for (const [name, send] of updates(live, patch, params)) {
        if (made.includes(name)) continue;
        const update = await sendUpdate(Name, send, context);
        throw waiting(`EKS to update ${name} of the cluster ${Name}`, context, {
          made: [...made, name],
          updateId: update?.id,
        });
      }
      if (!("Tags" in patch)) return;
      const resourceArn = tagTarget(live.arn, "arn");
      const eks = eksClient();
      try {
        await replaceTags(tagsOfMap(live.tags), params.Tags ?? {}, {
          untag: (tagKeys) => eks.untagResource({ resourceArn, tagKeys }),
          tag: (tags) => eks.tagResource({ resourceArn, tags }),
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    }),

  delete: async ({ Name }, _state, context) =>
    keepContext(context, async () => {
      const live = await findCluster(Name);
      if (!live) return;
      const waits = Number(context?.waits ?? 0);
      if (live.status === "DELETING" || context?.deletedAt !== undefined) {
        const deletedAt = Number(context?.deletedAt ?? waits);
        if (live.status !== "DELETING" && waits - deletedAt > STALE_READS) {
          throw new Error(
            `EKS accepted the delete of the cluster ${Name}, but the cluster has the state ${live.status}. ${healthOf(live)}Check it in the EKS console before you try again.`,
          );
        }
        throw waiting(`EKS to delete the cluster ${Name}`, context, {
          deletedAt,
        });
      }
      if (CHANGING.includes(live.status)) {
        throw waiting(`the cluster ${Name}, which is ${live.status}`, context);
      }
      if (live.deletionProtection) {
        throw new ResourceDeletionRefusedError(
          `The EKS cluster ${Name} has deletion protection. Set DeletionProtection to false and deploy, then delete the cluster.`,
        );
      }
      const eks = eksClient();
      try {
        await eks.deleteCluster({ name: Name });
      } catch (error) {
        const known = matchError(error, eks.deleteCluster);
        if (known?.kind === "not found") return;
        if (known?.kind === "refused") {
          throw new ResourceDeletionRefusedError(
            `EKS refused to delete the cluster ${Name}: ${messageOf(error)} Delete its node groups and Fargate profiles first, then try again.`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
      throw waiting(`EKS to delete the cluster ${Name}`, context, {
        deletedAt: waits,
      });
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this EKSCluster would delete everything in the cluster.";
    }
    if (!desired) return undefined;
    for (const [param, member] of FIXED_MEMBERS) {
      const before = memberOf(previous[param], member);
      const after = memberOf(desired[param], member);
      if (isUnknownAfterApply(after) || isUnknownAfterApply(desired[param])) {
        continue;
      }
      if (!sameValue(before, after)) {
        return fixedParam(`${param}.${member}`)();
      }
    }
    for (const name of OBSERVED) {
      const removed = removedMember(previous[name], desired[name], name);
      if (removed) {
        return `EKS keeps ${removed} when an update leaves it out. Set ${removed} to the value that you want instead of removing it.`;
      }
    }
    return undefined;
  },
});

export type EKSClusterInstance = InstanceType<typeof EKSCluster>;

type Params = EKSClusterCreateParams;
type LiveCluster = DescribeClusterOutput["cluster"];
type Context = Parameters<typeof waiting>[1];
type Update = Cluster["update"];
type Send = () => Promise<{ update: object }>;

/** The members that only a create can send, of params that can change. */
const FIXED_MEMBERS = [
  ["KubernetesNetworkConfig", "serviceIpv4Cidr"],
  ["KubernetesNetworkConfig", "ipFamily"],
  ["AccessConfig", "bootstrapClusterCreatorAdminPermissions"],
] as const;

const CHANGING = ["CREATING", "UPDATING", "PENDING"];

/** How often a cluster can look unchanged after the call that deletes it. */
const STALE_READS = 3;

/** From the first mode that a cluster can have to the last. */
const AUTHENTICATION_MODES = ["CONFIG_MAP", "API_AND_CONFIG_MAP", "API"];

const memberOf = (value: unknown, name: string) =>
  (value as Record<string, unknown> | undefined)?.[name];

const keyOf = (config: LiveCluster["encryptionConfig"]) =>
  config?.[0]?.provider?.keyArn;

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const healthOf = (live: LiveCluster) =>
  (live.health?.issues ?? [])
    .map(({ code, message }) => `${code}: ${message} `)
    .join("");

async function findCluster(name: string): Promise<LiveCluster | undefined> {
  const eks = eksClient();
  try {
    return (await eks.describeCluster({ name })).cluster;
  } catch (error) {
    const known = matchError(error, eks.describeCluster);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function readCluster(name: string): Promise<LiveCluster> {
  const live = await findCluster(name);
  if (!live) throw new ResourceNotFoundError("EKSCluster was not found");
  return live;
}

function checkActive(live: LiveCluster, context: Context): void {
  if (live.status === "FAILED") {
    throw new Error(
      `The EKS cluster ${live.name} has the state FAILED. ${healthOf(live)}Check the cluster in the EKS console before you deploy again.`,
    );
  }
  checkState(
    `the cluster ${live.name}`,
    live.status,
    { changing: [...CHANGING, "DELETING"], failed: [] },
    context,
  );
}

/** Returns the live settings by the names of the params. */
const settingsOf = (live: LiveCluster, params: Params | undefined) =>
  ({
    Version: observedVersion(params?.Version, live.version),
    ResourcesVpcConfig: live.resourcesVpcConfig,
    DeletionProtection: live.deletionProtection,
    KubernetesNetworkConfig: {
      ...live.kubernetesNetworkConfig,
      serviceIpv4Cidr: params?.KubernetesNetworkConfig?.serviceIpv4Cidr,
      ipFamily: params?.KubernetesNetworkConfig?.ipFamily,
    },
    EnabledLogTypes: (live.logging?.clusterLogging ?? []).flatMap((entry) =>
      entry.enabled ? (entry.types ?? []) : [],
    ),
    // Only the key matters. EKS no longer uses the list of resources.
    EncryptionConfig:
      keyOf(live.encryptionConfig) !== undefined &&
      keyOf(live.encryptionConfig) === keyOf(params?.EncryptionConfig)
        ? params?.EncryptionConfig
        : live.encryptionConfig,
    AccessConfig: {
      ...live.accessConfig,
      bootstrapClusterCreatorAdminPermissions:
        params?.AccessConfig?.bootstrapClusterCreatorAdminPermissions,
    },
    UpgradePolicy: live.upgradePolicy,
    ZonalShiftConfig: live.zonalShiftConfig,
    RemoteNetworkConfig: live.remoteNetworkConfig,
    ComputeConfig: live.computeConfig,
    StorageConfig: live.storageConfig,
    ControlPlaneScalingConfig: live.controlPlaneScalingConfig,
    KubeApiServerConfig: live.kubeApiServerConfig,
    KubeSchedulerConfig: live.kubeSchedulerConfig,
    KubeControllerManagerConfig: live.kubeControllerManagerConfig,
  }) as Partial<Params> as Params;

const minorOf = (version: string) => Number(version.split(".")[1]);

/** Compares two versions such as `1.9` and `1.33` by their numbers. */
function compareVersions(a: string, b: string): number {
  const [major, otherMajor] = [a, b].map((text) => Number(text.split(".")[0]));
  return major - otherMajor || minorOf(a) - minorOf(b);
}

/** Returns the version of config if the live one is the same or newer. */
const observedVersion = (
  wanted: string | undefined,
  live: string | undefined,
) =>
  wanted !== undefined &&
  live !== undefined &&
  compareVersions(live, wanted) >= 0
    ? wanted
    : live;

const loggingRequest = (types: Setting<"EnabledLogTypes">) => {
  const off = values["logging.clusterLogging[].types"].filter(
    (type) => !types.includes(type),
  );
  return {
    clusterLogging: [
      ...(types.length > 0 ? [{ types, enabled: true }] : []),
      ...(off.length > 0 ? [{ types: off, enabled: false }] : []),
    ],
  };
};

const createRequest = (params: Params): CreateClusterInput => ({
  name: params.Name,
  version: params.Version,
  roleArn: params.RoleArn,
  resourcesVpcConfig: params.ResourcesVpcConfig,
  kubernetesNetworkConfig: params.KubernetesNetworkConfig,
  logging: params.EnabledLogTypes && loggingRequest(params.EnabledLogTypes),
  tags: tagMap(params.Tags),
  encryptionConfig: params.EncryptionConfig?.length
    ? params.EncryptionConfig
    : undefined,
  accessConfig: params.AccessConfig,
  bootstrapSelfManagedAddons: params.BootstrapSelfManagedAddons,
  upgradePolicy: params.UpgradePolicy,
  zonalShiftConfig: params.ZonalShiftConfig,
  remoteNetworkConfig: params.RemoteNetworkConfig,
  computeConfig: params.ComputeConfig,
  storageConfig: params.StorageConfig,
  deletionProtection: params.DeletionProtection,
  controlPlaneScalingConfig: params.ControlPlaneScalingConfig,
  kubeApiServerConfig: params.KubeApiServerConfig,
  kubeSchedulerConfig: params.KubeSchedulerConfig,
  kubeControllerManagerConfig: params.KubeControllerManagerConfig,
});

/**
 * Returns the updates to make, in order. EKS takes one kind of change in each
 * update, so the members of a param can go into several. An update also sends
 * the live values that belong to the same kind, because it isn't documented
 * that EKS keeps what an update leaves out.
 */
function updates(
  live: LiveCluster,
  patch: object,
  params: Params,
): [name: string, send: Send][] {
  const eks = eksClient();
  const list: [string, Send][] = [];
  const config = (
    name: string,
    request: Omit<UpdateClusterConfigInput, "name">,
  ) =>
    list.push([
      name,
      () => eks.updateClusterConfig({ name: params.Name, ...request }),
    ]);

  const current = settingsOf(live, params);
  const observed = observedSettings(OBSERVED, current, params);
  const changes = (name: (typeof OBSERVED)[number], members?: string[]) => {
    const wanted = params[name];
    if (!(name in patch) || wanted === undefined) return false;
    return members
      ? members.some(
          (member) =>
            memberOf(wanted, member) !== undefined &&
            !sameValue(
              memberOf(wanted, member),
              memberOf(observed[name], member),
            ),
        )
      : !sameValue(wanted, observed[name]);
  };

  if (changes("DeletionProtection")) {
    config("DeletionProtection", {
      deletionProtection: params.DeletionProtection,
    });
  }
  if (changes("AccessConfig", ["authenticationMode"])) {
    config("AccessConfig", {
      accessConfig: {
        authenticationMode: params.AccessConfig?.authenticationMode,
      },
    });
  }
  const vpc = params.ResourcesVpcConfig;
  const liveVpc: Partial<LiveCluster["resourcesVpcConfig"]> =
    live.resourcesVpcConfig ?? {};
  if (
    changes("ResourcesVpcConfig", [
      "endpointPublicAccess",
      "endpointPrivateAccess",
      "publicAccessCidrs",
    ])
  ) {
    const endpointPublicAccess =
      vpc.endpointPublicAccess ?? liveVpc.endpointPublicAccess;
    config("the endpoint access", {
      resourcesVpcConfig: {
        endpointPublicAccess,
        endpointPrivateAccess:
          vpc.endpointPrivateAccess ?? liveVpc.endpointPrivateAccess,
        publicAccessCidrs:
          vpc.publicAccessCidrs ??
          (endpointPublicAccess && liveVpc.publicAccessCidrs?.length
            ? liveVpc.publicAccessCidrs
            : undefined),
      },
    });
  }
  if (changes("ResourcesVpcConfig", ["subnetIds", "securityGroupIds"])) {
    config("the subnets and security groups", {
      resourcesVpcConfig: {
        subnetIds: vpc.subnetIds,
        securityGroupIds:
          vpc.securityGroupIds ??
          (liveVpc.securityGroupIds?.length
            ? liveVpc.securityGroupIds
            : undefined),
      },
    });
  }
  if (changes("ResourcesVpcConfig", ["controlPlaneEgressMode"])) {
    config("controlPlaneEgressMode", {
      resourcesVpcConfig: {
        controlPlaneEgressMode: vpc.controlPlaneEgressMode,
      },
    });
  }
  if (changes("EnabledLogTypes") && params.EnabledLogTypes) {
    config("EnabledLogTypes", {
      logging: loggingRequest(params.EnabledLogTypes),
    });
  }
  if (changes("UpgradePolicy")) {
    config("UpgradePolicy", { upgradePolicy: params.UpgradePolicy });
  }
  if (changes("ZonalShiftConfig")) {
    config("ZonalShiftConfig", { zonalShiftConfig: params.ZonalShiftConfig });
  }
  if (
    changes("ComputeConfig") ||
    changes("StorageConfig") ||
    changes("KubernetesNetworkConfig", ["elasticLoadBalancing"])
  ) {
    const elasticLoadBalancing = merged(
      live.kubernetesNetworkConfig?.elasticLoadBalancing,
      params.KubernetesNetworkConfig?.elasticLoadBalancing,
    );
    config("Auto Mode", {
      computeConfig: merged(live.computeConfig, params.ComputeConfig),
      storageConfig: params.StorageConfig ?? live.storageConfig,
      kubernetesNetworkConfig: elasticLoadBalancing && { elasticLoadBalancing },
    });
  }
  if (changes("RemoteNetworkConfig")) {
    config("RemoteNetworkConfig", {
      remoteNetworkConfig: params.RemoteNetworkConfig,
    });
  }
  if (changes("ControlPlaneScalingConfig")) {
    config("ControlPlaneScalingConfig", {
      controlPlaneScalingConfig: params.ControlPlaneScalingConfig,
    });
  }
  if (
    changes("KubeApiServerConfig") ||
    changes("KubeSchedulerConfig") ||
    changes("KubeControllerManagerConfig")
  ) {
    config("the control plane components", {
      kubeApiServerConfig: merged(
        live.kubeApiServerConfig,
        params.KubeApiServerConfig,
      ),
      kubeSchedulerConfig:
        params.KubeSchedulerConfig ?? live.kubeSchedulerConfig,
      kubeControllerManagerConfig: merged(
        live.kubeControllerManagerConfig,
        params.KubeControllerManagerConfig,
      ),
    });
  }
  if (changes("EncryptionConfig") && params.EncryptionConfig?.length) {
    const encryptionConfig = params.EncryptionConfig;
    list.push([
      "EncryptionConfig",
      () =>
        eks.associateEncryptionConfig({
          clusterName: params.Name,
          encryptionConfig,
        }),
    ]);
  }
  if (changes("Version")) {
    list.push([
      "Version",
      () =>
        eks.updateClusterVersion({
          name: params.Name,
          version: params.Version,
        }),
    ]);
  }
  return list;
}

const merged = <T extends object>(live?: T, wanted?: T): T | undefined =>
  live || wanted ? ({ ...live, ...wanted } as T) : undefined;

async function sendUpdate(
  name: string,
  send: Send,
  context: Context,
): Promise<Update> {
  try {
    return (await send()).update as Update;
  } catch (error) {
    const known = matchError(error);
    // Another update runs, such as one that someone started in the console.
    if (known?.code === "ResourceInUseException") {
      throw waiting(
        `another update of the cluster ${name}: ${messageOf(error)}`,
        context,
        { updateId: undefined },
      );
    }
    throw mapToStandardError(error, { known });
  }
}

/** Waits for an update, and throws the errors of EKS if it failed. */
async function checkUpdate(
  name: string,
  updateId: string,
  context: Context,
): Promise<void> {
  const eks = eksClient();
  let update: Update;
  try {
    update = (await eks.describeUpdate({ name, updateId })).update as Update;
  } catch (error) {
    throw mapToStandardError(error, {
      known: matchError(error, eks.describeUpdate),
    });
  }
  if (update?.status === "Successful") return;
  if (update?.status === "Failed" || update?.status === "Cancelled") {
    const reasons = (update.errors ?? []).map(
      ({ errorCode, errorMessage }) => `${errorCode}: ${errorMessage}`,
    );
    if (update.cancellation?.reason) reasons.push(update.cancellation.reason);
    throw new Error(
      `EKS reports ${update.status} for the update ${update.type ?? updateId} of the cluster ${name}. ${reasons.join(" ")} Fix the cause, then deploy again.`,
    );
  }
  throw waiting(`EKS to update the cluster ${name}`, context);
}

/**
 * Why deploy doesn't make a change. This compares with the live cluster, so
 * that deploy accepts a change that someone made in EKS before.
 */
function unsafeChange(
  live: LiveCluster,
  patch: object,
  params: Params,
  recordedVersion: string | undefined,
): string | undefined {
  if ("Version" in patch && live.version !== undefined) {
    const { Version } = params;
    const order = compareVersions(Version, live.version);
    if (
      order < 0 &&
      (recordedVersion === undefined ||
        compareVersions(Version, recordedVersion) < 0)
    ) {
      return `It runs Kubernetes ${live.version}, and deploy doesn't go back to ${Version}. Set Version to ${live.version}.`;
    }
    const [major, minor] = live.version.split(".").map(Number);
    const next = `${major}.${minor + 1}`;
    if (order > 0 && Version !== next) {
      return `EKS upgrades one minor version at a time. It runs Kubernetes ${live.version}, so deploy ${next} first.`;
    }
  }
  const mode = live.accessConfig?.authenticationMode;
  const wantedMode = params.AccessConfig?.authenticationMode;
  if (
    "AccessConfig" in patch &&
    mode &&
    wantedMode &&
    AUTHENTICATION_MODES.indexOf(wantedMode) <
      AUTHENTICATION_MODES.indexOf(mode)
  ) {
    return `EKS can't change authenticationMode from ${mode} back to ${wantedMode}. Set it to ${mode}.`;
  }
  if (
    "ResourcesVpcConfig" in patch &&
    live.resourcesVpcConfig?.controlPlaneEgressMode === "CUSTOMER_ROUTED" &&
    params.ResourcesVpcConfig.controlPlaneEgressMode === "AWS_MANAGED"
  ) {
    return "EKS can't change controlPlaneEgressMode from CUSTOMER_ROUTED back to AWS_MANAGED. Set it to CUSTOMER_ROUTED.";
  }
  const keyArn = keyOf(live.encryptionConfig);
  if (
    "EncryptionConfig" in patch &&
    keyArn &&
    keyOf(params.EncryptionConfig) !== keyArn
  ) {
    return "EKS can't change or remove the KMS key of a cluster. Set EncryptionConfig to the live key.";
  }
  return unsafeAutoMode(live, patch, params);
}

/** Turning off a part of Auto Mode can stop nodes and what runs on them. */
function unsafeAutoMode(
  live: LiveCluster,
  patch: object,
  params: Params,
): string | undefined {
  const compute = params.ComputeConfig;
  const turnsOff = [
    "ComputeConfig" in patch &&
      live.computeConfig?.enabled &&
      compute?.enabled === false &&
      "ComputeConfig",
    "StorageConfig" in patch &&
      live.storageConfig?.blockStorage?.enabled &&
      params.StorageConfig?.blockStorage.enabled === false &&
      "StorageConfig",
    "KubernetesNetworkConfig" in patch &&
      live.kubernetesNetworkConfig?.elasticLoadBalancing?.enabled &&
      params.KubernetesNetworkConfig?.elasticLoadBalancing?.enabled === false &&
      "elasticLoadBalancing",
  ].find(Boolean);
  if (turnsOff) {
    return `Deploy doesn't turn off ${turnsOff} of EKS Auto Mode, because that can stop workloads and their traffic. Set enabled to true, or turn Auto Mode off in EKS first.`;
  }
  if (!("ComputeConfig" in patch) || !live.computeConfig?.enabled) {
    return undefined;
  }
  const { nodePools, nodeRoleArn } = live.computeConfig;
  if (
    nodeRoleArn &&
    compute?.nodeRoleArn !== undefined &&
    compute.nodeRoleArn !== nodeRoleArn
  ) {
    return "EKS can't change nodeRoleArn while Auto Mode is on. Set it to the live role.";
  }
  const dropped = compute?.nodePools
    ? (nodePools ?? []).filter((pool) => !compute.nodePools?.includes(pool))
    : [];
  return dropped.length > 0
    ? `Deploy doesn't remove the node pools ${dropped.join(", ")}, because that can stop the workloads on their nodes. Add them to nodePools, or remove them in EKS first.`
    : undefined;
}
