// Checking level: standard
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  isPlainObject,
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import type {
  CreateAutoScalingGroupInput,
  DescribeAutoScalingGroupsOutput,
} from "@notation/blueprints-aws-auto-scaling";
import { inConfigOrder } from "src/resources/utils/config-order";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { onlyConfigured } from "src/resources/utils/only-configured";
import { optionalPackage } from "src/resources/utils/optional-package";
import type { Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { autoScalingClient } from "./client";
import {
  mixedInstancesPolicy,
  type MixedInstancesPolicy,
} from "./mixed-instances-policy";

const values = (
  await optionalPackage(
    "auto-scaling",
    () => import("@notation/blueprints-aws-auto-scaling/auto-scaling-group"),
  )
).values;

const launchTemplate = v.strictObject({
  LaunchTemplateId: v.string(),
  /** A version number, `$Default` or `$Latest`. `$Default` if left out. */
  Version: v.optional(v.string()),
});

const trafficSource = v.strictObject({
  /** The ARN of a target group, or the name of a Classic Load Balancer. */
  Identifier: v.string(),
  /** `elbv2` is a target group of Elastic Load Balancing. */
  Type: v.picklist(["elb", "elbv2", "vpc-lattice"]),
});

const maintenancePolicy = v.strictObject({
  MinHealthyPercentage: v.pipe(
    v.number(),
    v.integer(),
    v.minValue(0),
    v.maxValue(100),
  ),
  MaxHealthyPercentage: v.pipe(
    v.number(),
    v.integer(),
    v.minValue(100),
    v.maxValue(200),
  ),
});

const zoneDistribution = v.strictObject({
  CapacityDistributionStrategy: v.picklist(
    values["AvailabilityZoneDistribution.CapacityDistributionStrategy"],
  ),
});

const zoneImpairment = v.strictObject({
  ZonalShiftEnabled: v.optional(v.boolean()),
  ImpairedZoneHealthCheckBehavior: v.optional(
    v.picklist(
      values[
        "AvailabilityZoneImpairmentPolicy.ImpairedZoneHealthCheckBehavior"
      ],
    ),
  ),
});

const capacityReservation = v.strictObject({
  CapacityReservationPreference: v.optional(
    v.picklist(
      values["CapacityReservationSpecification.CapacityReservationPreference"],
    ),
  ),
  CapacityReservationTarget: v.optional(
    v.strictObject({
      CapacityReservationIds: v.optional(v.array(v.string())),
      CapacityReservationResourceGroupArns: v.optional(v.array(v.string())),
    }),
  ),
});

const lifecyclePolicy = v.strictObject({
  RetentionTriggers: v.strictObject({
    /** Whether an instance stays when its termination hook is abandoned. */
    TerminateHookAbandon: v.picklist(
      values["InstanceLifecyclePolicy.RetentionTriggers.TerminateHookAbandon"],
    ),
  }),
});

const groupTags = v.record(
  v.pipe(
    v.string(),
    v.maxLength(128),
    v.regex(
      /^(?!aws:)./is,
      "Expected a tag key that isn't empty and doesn't start with aws:",
    ),
  ),
  v.pipe(v.string(), v.maxLength(256)),
);

export type AutoScalingGroupKey = { AutoScalingGroupName: string };

export type AutoScalingGroupUpdateParams = {
  LaunchTemplate?: v.InferOutput<typeof launchTemplate>;
  MixedInstancesPolicy?: MixedInstancesPolicy;
  SubnetIds: string[];
  MinSize: number;
  MaxSize: number;
  DesiredCapacity?: number;
  DesiredCapacityType?: (typeof values)["DesiredCapacityType"][number];
  DefaultCooldown?: number;
  DefaultInstanceWarmup?: number | null;
  HealthCheckType?: string;
  HealthCheckGracePeriod?: number;
  TrafficSources?: v.InferOutput<typeof trafficSource>[];
  PlacementGroup?: string | null;
  TerminationPolicies?: string[];
  NewInstancesProtectedFromScaleIn?: boolean;
  CapacityRebalance?: boolean;
  MaxInstanceLifetime?: number | null;
  InstanceMaintenancePolicy?: v.InferOutput<typeof maintenancePolicy> | null;
  AvailabilityZoneDistribution?: v.InferOutput<typeof zoneDistribution>;
  AvailabilityZoneImpairmentPolicy?: v.InferOutput<typeof zoneImpairment>;
  CapacityReservationSpecification?: v.InferOutput<typeof capacityReservation>;
  InstanceLifecyclePolicy?: v.InferOutput<typeof lifecyclePolicy>;
  ServiceLinkedRoleARN?: string;
  DeletionProtection?: (typeof values)["DeletionProtection"][number];
  Tags?: Tags;
  PropagatedTags?: Tags;
};

export type AutoScalingGroupSchema = {
  Key: AutoScalingGroupKey;
  CreateParams: AutoScalingGroupKey & AutoScalingGroupUpdateParams;
  UpdateParams: AutoScalingGroupUpdateParams;
  ReadResult: { AutoScalingGroupARN: string };
};

const autoScalingGroup = resource<AutoScalingGroupSchema>({
  type: "aws/auto-scaling/AutoScalingGroup",
  provider: "@notation/aws/resources/auto-scaling",
  deletes: "instances and the data on them",
  // A string, because the ec2 package is optional. A subnet can't be deleted
  // while it holds an instance of the group.
  blocksDeleteOf: ["aws/ec2/EC2Subnet"],
  requireCreateResult: true,
  readLagsCreate: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;
const count = v.pipe(v.number(), v.integer(), v.minValue(0));
const flag = { ...optional, value: v.boolean(), default: false } as const;

const autoScalingGroupSchema = autoScalingGroup.defineSchema({
  /** Unique in the account and region. */
  AutoScalingGroupName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[!-9;-~]{1,255}$/,
        "Expected 1 to 255 ASCII characters without spaces and colons",
      ),
    ),
  },
  /** What the group launches. Either this or `MixedInstancesPolicy`. */
  LaunchTemplate: { ...optional, value: launchTemplate },
  /** Several instance types, or both Spot and On-Demand instances. */
  MixedInstancesPolicy: { ...optional, value: mixedInstancesPolicy },
  /** The subnets that the group launches instances in, in any order. */
  SubnetIds: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.array(v.string()), v.minLength(1)),
  },
  /** A lower limit can terminate instances, and a higher one can start some. */
  MinSize: { propertyType: "param", presence: "required", value: count },
  MaxSize: { propertyType: "param", presence: "required", value: count },
  /**
   * The size that the group starts with. Deploy sets it again only when it
   * changes in the config, so that it doesn't undo what scaling policies do.
   */
  DesiredCapacity: { ...optional, value: count },
  DesiredCapacityType: {
    ...optional,
    value: v.picklist(values.DesiredCapacityType),
    default: "units",
  },
  /** Seconds between two actions of a simple scaling policy. */
  DefaultCooldown: { ...optional, value: count, default: 300 },
  /** Seconds until the metrics of a new instance count. */
  DefaultInstanceWarmup: {
    ...optional,
    value: v.nullable(count),
    default: null,
  },
  /**
   * The health checks, separated by commas, such as `ELB` or `ELB,EBS`. The
   * group always checks `EC2` as well.
   */
  HealthCheckType: {
    ...optional,
    value: v.pipe(
      v.string(),
      v.regex(
        /^(EC2|EBS|ELB|VPC_LATTICE)(,(EC2|EBS|ELB|VPC_LATTICE))*$/,
        "Expected EC2, EBS, ELB and VPC_LATTICE, separated by commas",
      ),
    ),
    default: "EC2",
  },
  /** Seconds before a failed health check of a new instance counts. */
  HealthCheckGracePeriod: { ...optional, value: count, default: 0 },
  /**
   * The load balancers and target groups that get the instances. Deploy
   * ignores them while this is unset. Use an empty list to detach all.
   */
  TrafficSources: { ...optional, value: v.array(trafficSource) },
  PlacementGroup: {
    ...optional,
    value: v.nullable(v.pipe(v.string(), v.minLength(1), v.maxLength(255))),
    default: null,
  },
  /** How the group chooses an instance to terminate, in this order. */
  TerminationPolicies: {
    ...optional,
    value: v.pipe(
      v.array(
        v.pipe(
          v.string(),
          v.check(
            (policy) =>
              policy.startsWith("arn:") ||
              (policy !== "arn" &&
                (values.TerminationPolicies as readonly string[]).includes(
                  policy,
                )),
            "Expected the name of a termination policy or the ARN of a Lambda function",
          ),
        ),
      ),
      v.minLength(1),
    ),
    default: ["Default"],
  },
  /** Deploy refuses to delete a group that has a protected instance. */
  NewInstancesProtectedFromScaleIn: flag,
  /** Whether a new Spot instance starts when one may be interrupted soon. */
  CapacityRebalance: flag,
  /** Seconds after which the group replaces an instance. */
  MaxInstanceLifetime: {
    ...optional,
    value: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(86_400))),
    default: null,
  },
  /** How many healthy instances the group keeps while it replaces some. */
  InstanceMaintenancePolicy: {
    ...optional,
    value: v.nullable(maintenancePolicy),
    default: null,
  },
  AvailabilityZoneDistribution: { ...optional, value: zoneDistribution },
  AvailabilityZoneImpairmentPolicy: { ...optional, value: zoneImpairment },
  CapacityReservationSpecification: { ...optional, value: capacityReservation },
  InstanceLifecyclePolicy: { ...optional, value: lifecyclePolicy },
  /** The account's `AWSServiceRoleForAutoScaling` role if it is left out. */
  ServiceLinkedRoleARN: { ...optional, value: v.string() },
  /** Both levels also stop deploy from deleting a group with instances. */
  DeletionProtection: {
    ...optional,
    value: v.picklist(values.DeletionProtection),
    default: "none",
  },
  /** The tags of only the group. */
  Tags: { ...optional, value: groupTags, default: {} },
  /** The tags of the group that each new instance gets too. */
  PropagatedTags: { ...optional, value: groupTags, default: {} },
  AutoScalingGroupARN: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

/**
 * An Auto Scaling group. Create fails when a group has the name, and deploy
 * doesn't take it over. Deploy doesn't wait until the instances are in
 * service. Delete terminates them first.
 *
 * Follows the blueprints `aws/auto-scaling/auto-scaling-group`,
 * `aws/auto-scaling/tag` and `aws/auto-scaling/traffic-source-attachment`, all
 * at version 1.0.0.
 */
export const AutoScalingGroup = autoScalingGroupSchema.defineOperations({
  create: async (params) => {
    const name = params.AutoScalingGroupName;
    const settings = Object.entries(params).flatMap(([field, value]) =>
      value == null ? [] : [field],
    );
    try {
      await autoScalingClient().createAutoScalingGroup({
        AutoScalingGroupName: name,
        ...groupRequest(params, settings),
        MinSize: params.MinSize,
        MaxSize: params.MaxSize,
        TrafficSources: params.TrafficSources?.length
          ? params.TrafficSources
          : undefined,
        Tags: tagRequests(name, wantedTags(params)),
        // The config has exactly one of the fields that say what to launch.
      } as CreateAutoScalingGroupInput);
    } catch (error) {
      const known = matchError(error);
      if (known?.kind === "already exists") {
        throw new Error(
          `An Auto Scaling group named ${name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the group. Check it in EC2, and delete it only if it is yours.`,
          { cause: error },
        );
      }
      // Another attempt is safe, because AWS refuses a name that exists.
      if (known?.kind === "retry") throw mapToStandardError(error, { known });
      throw mapToStandardCreateError(error, { known });
    }
  },

  read: async ({ AutoScalingGroupName }, context, params) => {
    const group = await describe(AutoScalingGroupName);
    if (!group) {
      throw new ResourceNotFoundError("The Auto Scaling group was not found");
    }
    if (group.Status) {
      throw waiting(`${AutoScalingGroupName} to be deleted`, context);
    }
    const tags = group.Tags ?? [];
    return inConfigOrder(
      {
        AutoScalingGroupName,
        AutoScalingGroupARN: group.AutoScalingGroupARN,
        LaunchTemplate: readTemplate(group, params?.LaunchTemplate),
        MixedInstancesPolicy: onlyConfigured(
          group.MixedInstancesPolicy,
          params?.MixedInstancesPolicy,
        ) as MixedInstancesPolicy | undefined,
        SubnetIds: list(group.VPCZoneIdentifier),
        MinSize: group.MinSize,
        MaxSize: group.MaxSize,
        // DesiredCapacity is left out, because scaling changes it.
        DesiredCapacityType: group.DesiredCapacityType ?? "units",
        DefaultCooldown: group.DefaultCooldown,
        DefaultInstanceWarmup: group.DefaultInstanceWarmup ?? null,
        HealthCheckType: readHealthChecks(
          group.HealthCheckType,
          params?.HealthCheckType,
        ),
        HealthCheckGracePeriod: group.HealthCheckGracePeriod ?? 0,
        TrafficSources: (group.TrafficSources ?? []).map(
          ({ Identifier, Type }) => ({ Identifier, Type }),
        ) as v.InferOutput<typeof trafficSource>[],
        PlacementGroup: group.PlacementGroup || null,
        TerminationPolicies: group.TerminationPolicies ?? ["Default"],
        NewInstancesProtectedFromScaleIn:
          group.NewInstancesProtectedFromScaleIn ?? false,
        CapacityRebalance: group.CapacityRebalance ?? false,
        MaxInstanceLifetime: group.MaxInstanceLifetime || null,
        InstanceMaintenancePolicy: readMaintenancePolicy(group),
        ...readOptional(group, params),
        DeletionProtection: group.DeletionProtection ?? "none",
        Tags: tagsWhere(tags, false),
        PropagatedTags: tagsWhere(tags, true),
      },
      params,
      ["SubnetIds", "TrafficSources"],
    );
  },

  update: (key, patch, params, state, context) =>
    keepContext(context, async () => {
      const name = key.AutoScalingGroupName;
      // While it waits for a traffic source, deploy doesn't send the rest
      // again. That could undo a scaling action.
      if (!context?.updated) {
        const group = await describe(name);
        if (!group) {
          throw new ResourceNotFoundError(
            "The Auto Scaling group was not found",
          );
        }
        if (isForeign(group, state)) throw new Error(foreign(name));
        refuseOtherKind(group, params);
        await updateGroup(name, patch, params);
        if ("Tags" in patch || "PropagatedTags" in patch) {
          await setTags(name, group, params);
        }
      }
      if ("TrafficSources" in patch) {
        await setTrafficSources(name, params.TrafficSources ?? [], context);
      }
    }),

  delete: (key, state, context) =>
    keepContext(context, async () => {
      const name = key.AutoScalingGroupName;
      const group = await describe(name);
      if (!group) return;
      if (isForeign(group, state)) {
        // This delete already removed ours.
        if (context?.emptied) return;
        throw new Error(foreign(name));
      }
      if (group.Status) throw waiting(`${name} to be deleted`, context);
      refuseProtected(group);
      const emptied = { emptied: true };
      if (group.Instances?.length) {
        if (!context?.emptied) await empty(name);
        throw waiting(
          `the instances of ${name} to terminate`,
          context,
          emptied,
        );
      }
      try {
        await autoScalingClient().deleteAutoScalingGroup({
          AutoScalingGroupName: name,
        });
      } catch (error) {
        // The blueprint has no error for a group that is gone.
        if (!(await describe(name))) return;
        throw mapToStandardError(error);
      }
      throw waiting(`${name} to be deleted`, context, emptied);
    }),

  rejectChange: (previous, desired, { replace, requested }) => {
    const name = previous.AutoScalingGroupName;
    if (!desired) {
      return previous.DeletionProtection === "prevent-all-deletion"
        ? `Deletion protection of the Auto Scaling group ${name} is on. Set DeletionProtection to "none" and deploy, before you remove the group.`
        : undefined;
    }
    if (replace) {
      if (requested) return undefined;
      return `This change would replace the Auto Scaling group ${name}. That terminates its instances, and deletes its scaling policies, lifecycle hooks and scheduled actions. Declare a group with another ID and name instead, move the traffic to it, and then remove this one.`;
    }
    if (kindOf(previous) !== kindOf(desired)) {
      return `AWS can replace the running instances of ${name} when it changes between LaunchTemplate and MixedInstancesPolicy. Declare a group with another ID and name instead, and move the traffic to it.`;
    }
    const kept = removedMember(previous, desired);
    return kept
      ? `AWS keeps ${kept} of the Auto Scaling group ${name} when an update leaves it out, so deploy can't remove it. Set it to the value that you want instead.`
      : undefined;
  },

  deriveParams: ({ config }) => {
    if (
      (config.LaunchTemplate === undefined) ===
      (config.MixedInstancesPolicy === undefined)
    ) {
      throw new Error("Set either LaunchTemplate or MixedInstancesPolicy.");
    }
    const propagated = Object.keys(config.PropagatedTags ?? {});
    const twice = propagated.find((key) =>
      Object.hasOwn(config.Tags ?? {}, key),
    );
    if (twice !== undefined) {
      throw new Error(
        `The tag ${twice} is in both Tags and PropagatedTags. Keep it only in PropagatedTags if new instances should get it.`,
      );
    }
    return {};
  },
});

export type AutoScalingGroupInstance = InstanceType<typeof AutoScalingGroup>;

type Group = DescribeAutoScalingGroupsOutput["AutoScalingGroups"][number];
type Params = AutoScalingGroupUpdateParams;

async function describe(name: string): Promise<Group | undefined> {
  try {
    const { AutoScalingGroups } =
      await autoScalingClient().describeAutoScalingGroups({
        AutoScalingGroupNames: [name],
      });
    return AutoScalingGroups?.find(
      (group) => group.AutoScalingGroupName === name,
    );
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/** Whether someone else made the group after ours was deleted. */
const isForeign = (
  group: Group,
  state: { AutoScalingGroupARN?: string } | undefined,
) =>
  state?.AutoScalingGroupARN !== undefined &&
  state.AutoScalingGroupARN !== group.AutoScalingGroupARN;

const foreign = (name: string) =>
  `The Auto Scaling group ${name} was deleted and created again outside Notation, so deploy doesn't change or delete it. Delete it yourself if you don't need it, or use another name.`;

const list = (text: string | undefined) =>
  (text ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

// AWS keeps the version of an update that leaves it out.
const withVersion = <T extends { Version?: string }>(template: T) => ({
  ...template,
  Version: template.Version ?? "$Default",
});

function mixedRequest(policy: MixedInstancesPolicy) {
  const { LaunchTemplateSpecification, Overrides } = policy.LaunchTemplate;
  return {
    ...policy,
    LaunchTemplate: {
      LaunchTemplateSpecification: withVersion(LaunchTemplateSpecification),
      Overrides: Overrides?.map(({ LaunchTemplateSpecification, ...rest }) => ({
        ...rest,
        ...(LaunchTemplateSpecification && {
          LaunchTemplateSpecification: withVersion(LaunchTemplateSpecification),
        }),
      })),
    },
  };
}

const same =
  <K extends keyof Params>(name: K) =>
  (params: Params) => ({ [name]: params[name] });

/**
 * The fields that the create and the update take. A param that the config
 * leaves out gives the value that clears the field.
 */
const toRequest = {
  LaunchTemplate: ({ LaunchTemplate }) => ({
    LaunchTemplate: LaunchTemplate && withVersion(LaunchTemplate),
  }),
  MixedInstancesPolicy: ({ MixedInstancesPolicy }) => ({
    MixedInstancesPolicy:
      MixedInstancesPolicy && mixedRequest(MixedInstancesPolicy),
  }),
  SubnetIds: ({ SubnetIds }) => ({ VPCZoneIdentifier: SubnetIds.join(",") }),
  MinSize: same("MinSize"),
  MaxSize: same("MaxSize"),
  DesiredCapacity: same("DesiredCapacity"),
  DesiredCapacityType: (params) => ({
    DesiredCapacityType: params.DesiredCapacityType ?? "units",
  }),
  DefaultCooldown: (params) => ({
    DefaultCooldown: params.DefaultCooldown ?? 300,
  }),
  DefaultInstanceWarmup: (params) => ({
    DefaultInstanceWarmup: params.DefaultInstanceWarmup ?? -1,
  }),
  HealthCheckType: (params) => ({
    HealthCheckType: params.HealthCheckType ?? "EC2",
  }),
  HealthCheckGracePeriod: (params) => ({
    HealthCheckGracePeriod: params.HealthCheckGracePeriod ?? 0,
  }),
  PlacementGroup: (params) => ({ PlacementGroup: params.PlacementGroup ?? "" }),
  TerminationPolicies: (params) => ({
    TerminationPolicies: params.TerminationPolicies ?? ["Default"],
  }),
  NewInstancesProtectedFromScaleIn: (params) => ({
    NewInstancesProtectedFromScaleIn:
      params.NewInstancesProtectedFromScaleIn ?? false,
  }),
  CapacityRebalance: (params) => ({
    CapacityRebalance: params.CapacityRebalance ?? false,
  }),
  MaxInstanceLifetime: (params) => ({
    MaxInstanceLifetime: params.MaxInstanceLifetime ?? 0,
  }),
  InstanceMaintenancePolicy: (params) => ({
    InstanceMaintenancePolicy: params.InstanceMaintenancePolicy ?? {
      MinHealthyPercentage: -1,
      MaxHealthyPercentage: -1,
    },
  }),
  AvailabilityZoneDistribution: same("AvailabilityZoneDistribution"),
  AvailabilityZoneImpairmentPolicy: same("AvailabilityZoneImpairmentPolicy"),
  CapacityReservationSpecification: same("CapacityReservationSpecification"),
  InstanceLifecyclePolicy: same("InstanceLifecyclePolicy"),
  ServiceLinkedRoleARN: same("ServiceLinkedRoleARN"),
  DeletionProtection: (params) => ({
    DeletionProtection: params.DeletionProtection ?? "none",
  }),
} satisfies Partial<
  Record<keyof Params, (params: Params) => Record<string, unknown>>
>;

type GroupRequest = Omit<
  Parameters<ReturnType<typeof autoScalingClient>["updateAutoScalingGroup"]>[0],
  "AutoScalingGroupName"
>;

const groupRequest = (params: Params, fields: string[]): GroupRequest =>
  Object.assign(
    {},
    ...fields.map((field) =>
      toRequest[field as keyof typeof toRequest]?.(params),
    ),
  );

async function updateGroup(
  AutoScalingGroupName: string,
  patch: Partial<Params>,
  params: Params,
): Promise<void> {
  const request = groupRequest(params, Object.keys(patch));
  if (Object.keys(request).length === 0) return;
  try {
    await autoScalingClient().updateAutoScalingGroup({
      AutoScalingGroupName,
      ...request,
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}

const kindOf = (params: Partial<Params>) =>
  params.MixedInstancesPolicy === undefined
    ? "LaunchTemplate"
    : "MixedInstancesPolicy";

/** Someone can have changed the kind outside deploy. */
function refuseOtherKind(group: Group, params: Params): void {
  const live = group.MixedInstancesPolicy
    ? "MixedInstancesPolicy"
    : "LaunchTemplate";
  const wanted = kindOf(params);
  if (live === wanted) return;
  throw new Error(
    `The Auto Scaling group ${group.AutoScalingGroupName} was changed to a ${live} outside Notation, and AWS can replace its running instances if deploy changes it back. Set ${live} in the config, or change the group back yourself.`,
  );
}

const keptWhenOmitted = [
  "MixedInstancesPolicy",
  "AvailabilityZoneDistribution",
  "AvailabilityZoneImpairmentPolicy",
  "CapacityReservationSpecification",
  "InstanceLifecyclePolicy",
  "ServiceLinkedRoleARN",
  "TrafficSources",
] as const;

/** Returns the path of a member that AWS would keep if the config drops it. */
function removedMember(
  previous: Partial<Params>,
  desired: Params,
): string | undefined {
  for (const name of keptWhenOmitted) {
    const path = removedPath(previous[name], desired[name], name);
    if (path) return path;
  }
  return undefined;
}

function removedPath(
  previous: unknown,
  desired: unknown,
  path: string,
): string | undefined {
  // Deploy sends the default version when the config has none.
  if (previous == null || path.endsWith(".Version")) return undefined;
  if (desired == null) return path;
  if (!isPlainObject(previous) || !isPlainObject(desired)) return undefined;
  if (isUnknownAfterApply(desired)) return undefined;
  for (const [name, value] of Object.entries(previous)) {
    const found = removedPath(value, desired[name], `${path}.${name}`);
    if (found) return found;
  }
  return undefined;
}

function readTemplate(
  group: Group,
  wanted: Params["LaunchTemplate"],
): Params["LaunchTemplate"] {
  const { LaunchTemplateId, Version = "$Default" } = group.LaunchTemplate ?? {};
  if (!LaunchTemplateId) return undefined;
  // A config without a version means the default one.
  return wanted?.Version === undefined && Version === "$Default"
    ? { LaunchTemplateId }
    : { LaunchTemplateId, Version };
}

/** Returns the config if it has the same checks. EC2 is always one of them. */
function readHealthChecks(read: string | undefined, wanted: unknown): string {
  const checks = (text: string) =>
    [...new Set(["EC2", ...list(text)])].sort().join(",");
  const live = read || "EC2";
  const config = typeof wanted === "string" ? wanted : "EC2";
  return checks(live) === checks(config) ? config : live;
}

function readMaintenancePolicy(group: Group) {
  const { MinHealthyPercentage, MaxHealthyPercentage } =
    group.InstanceMaintenancePolicy ?? {};
  return MinHealthyPercentage == null || MaxHealthyPercentage == null
    ? null
    : { MinHealthyPercentage, MaxHealthyPercentage };
}

/** The settings that deploy compares only in the parts that the config has. */
function readOptional(group: Group, params: Params | undefined) {
  return Object.fromEntries(
    (
      [
        "AvailabilityZoneDistribution",
        "AvailabilityZoneImpairmentPolicy",
        "CapacityReservationSpecification",
        "InstanceLifecyclePolicy",
        "ServiceLinkedRoleARN",
      ] as const
    ).flatMap((name) =>
      group[name] === undefined
        ? []
        : [[name, onlyConfigured(group[name], params?.[name])]],
    ),
  ) as Partial<Params>;
}

type GroupTag = { value: string; propagate: boolean };

const wantedTags = ({ Tags = {}, PropagatedTags = {} }: Params) =>
  new Map<string, GroupTag>([
    ...Object.entries(Tags).map(
      ([key, value]) => [key, { value, propagate: false }] as const,
    ),
    ...Object.entries(PropagatedTags).map(
      ([key, value]) => [key, { value, propagate: true }] as const,
    ),
  ]);

const tagRequests = (ResourceId: string, tags: Map<string, GroupTag>) =>
  [...tags].map(([Key, { value, propagate }]) => ({
    ResourceId,
    ResourceType: "auto-scaling-group" as const,
    Key,
    Value: value,
    PropagateAtLaunch: propagate,
  }));

/** Leaves out the tags that only AWS can set. */
const tagsWhere = (
  tags: NonNullable<Group["Tags"]>,
  propagate: boolean,
): Tags =>
  Object.fromEntries(
    tags.flatMap(({ Key, Value, PropagateAtLaunch }) =>
      Key.startsWith("aws:") || (PropagateAtLaunch ?? false) !== propagate
        ? []
        : [[Key, Value ?? ""]],
    ),
  );

async function setTags(
  name: string,
  group: Group,
  params: Params,
): Promise<void> {
  const autoScaling = autoScalingClient();
  const live = group.Tags ?? [];
  const current = wantedTags({
    ...params,
    Tags: tagsWhere(live, false),
    PropagatedTags: tagsWhere(live, true),
  });
  const wanted = wantedTags(params);
  const removed = [...current].filter(([key]) => !wanted.has(key));
  const changed = [...wanted].filter(([key, tag]) => {
    const old = current.get(key);
    return old?.value !== tag.value || old.propagate !== tag.propagate;
  });
  try {
    // Removes tags first, so that the group stays within its limit.
    for (const part of parts(removed, 25)) {
      await autoScaling.deleteTags({
        // With a value, AWS keeps a tag that has another value by now.
        Tags: tagRequests(name, new Map(part)).map(
          ({ ResourceId, ResourceType, Key }) => ({
            ResourceId,
            ResourceType,
            Key,
          }),
        ),
      });
    }
    for (const part of parts(changed, 25)) {
      await autoScaling.createOrUpdateTags({
        Tags: tagRequests(name, new Map(part)),
      });
    }
  } catch (error) {
    throw mapToStandardError(error);
  }
}

function parts<T>(entries: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < entries.length; i += size) {
    result.push(entries.slice(i, i + size));
  }
  return result;
}

async function readTrafficSources(AutoScalingGroupName: string) {
  const autoScaling = autoScalingClient();
  const found = [];
  let NextToken: string | undefined;
  do {
    const page = await autoScaling.describeTrafficSources({
      AutoScalingGroupName,
      NextToken,
    });
    found.push(...(page.TrafficSources ?? []));
    NextToken = page.NextToken || undefined;
  } while (NextToken);
  return found;
}

/**
 * Attaches the traffic sources that are missing and then detaches the others,
 * so that the instances always get traffic. Waits until AWS has registered and
 * deregistered the instances.
 */
async function setTrafficSources(
  name: string,
  wanted: v.InferOutput<typeof trafficSource>[],
  context: ResourceOperationContext | undefined,
): Promise<void> {
  const autoScaling = autoScalingClient();
  const done = { updated: true };
  try {
    const current = await readTrafficSources(name);
    const find = (
      id: string | undefined,
      entries: { Identifier?: string | undefined }[],
    ) => entries.some((entry) => entry.Identifier === id);
    const missing = wanted.filter((entry) => !find(entry.Identifier, current));
    for (const TrafficSources of parts(missing, 10)) {
      await autoScaling.attachTrafficSources({
        AutoScalingGroupName: name,
        TrafficSources,
      });
    }
    const pending = current.filter(
      ({ Identifier, State }) =>
        find(Identifier, wanted) && State !== "Added" && State !== "InService",
    );
    if (missing.length + pending.length > 0) {
      throw waiting(`AWS to attach traffic sources to ${name}`, context, done);
    }
    const extra = current.filter(
      ({ Identifier, State }) =>
        !find(Identifier, wanted) && State !== "Removed",
    );
    const attached = extra.filter(({ State }) => State !== "Removing");
    for (const part of parts(attached, 10)) {
      await autoScaling.detachTrafficSources({
        AutoScalingGroupName: name,
        TrafficSources: part.map(({ Identifier, Type }) => ({
          Identifier: Identifier!,
          Type,
        })),
      });
    }
    if (extra.length > 0) {
      throw waiting(`${name} to drain old traffic sources`, context, done);
    }
  } catch (error) {
    // The next attempt must not send the rest of the update again.
    if (matchError(error)?.kind === "retry") {
      throw waiting(`AWS to change ${name}`, context, done);
    }
    throw error;
  }
}

/** Throws before the delete changes anything. */
function refuseProtected(group: Group): void {
  const name = group.AutoScalingGroupName;
  const instances = group.Instances ?? [];
  const protection = group.DeletionProtection ?? "none";
  if (
    protection === "prevent-all-deletion" ||
    (protection !== "none" && instances.length > 0)
  ) {
    throw new Error(
      `Deletion protection of the Auto Scaling group ${name} is set to ${protection}. Set DeletionProtection to "none" and deploy, before you delete the group and its instances.`,
    );
  }
  const safe = instances.filter((instance) => instance.ProtectedFromScaleIn);
  if (safe.length > 0) {
    throw new Error(
      `The Auto Scaling group ${name} has instances that are protected from scale-in: ${safe.map(({ InstanceId }) => InstanceId).join(", ")}. Remove their protection in EC2 before you delete the group.`,
    );
  }
  if (group.WarmPoolConfiguration) {
    throw new Error(
      `The Auto Scaling group ${name} has a warm pool, which Notation doesn't manage. Delete the warm pool before you delete the group.`,
    );
  }
}

/** A maximum of 0 keeps scaling policies from starting new instances. */
async function empty(AutoScalingGroupName: string): Promise<void> {
  try {
    await autoScalingClient().updateAutoScalingGroup({
      AutoScalingGroupName,
      MinSize: 0,
      MaxSize: 0,
      DesiredCapacity: 0,
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}
