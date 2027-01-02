// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { RunJobFlowInput } from "@notation/blueprints-aws-emr";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { emrClient } from "./client";
import {
  emrName,
  findActive,
  findCluster,
  isTerminated,
  type LiveCluster,
} from "./shared";

const values = (
  await optionalPackage(
    "emr",
    () => import("@notation/blueprints-aws-emr/cluster"),
  )
).values;

const text = v.pipe(v.string(), v.minLength(1));
const whole = (min: number, max?: number) =>
  v.pipe(
    v.number(),
    v.integer(),
    v.minValue(min),
    v.maxValue(max ?? Number.MAX_SAFE_INTEGER),
  );
const nodeRole = v.picklist(["MASTER", "CORE", "TASK"]);

const ebsConfiguration = v.strictObject({
  EbsBlockDeviceConfigs: v.optional(
    v.array(
      v.strictObject({
        VolumeSpecification: v.strictObject({
          VolumeType: text,
          SizeInGB: whole(1),
          Iops: v.optional(whole(1)),
          Throughput: v.optional(whole(0)),
        }),
        VolumesPerInstance: v.optional(whole(1)),
      }),
    ),
  ),
  EbsOptimized: v.optional(v.boolean()),
});

const capacityReservations = v.strictObject({
  UsageStrategy: v.optional(v.picklist(["use-capacity-reservations-first"])),
  CapacityReservationPreference: v.optional(v.picklist(["open", "none"])),
  CapacityReservationResourceGroupArn: v.optional(text),
});
const spotStrategy = v.picklist([
  "capacity-optimized",
  "price-capacity-optimized",
  "lowest-price",
  "diversified",
  "capacity-optimized-prioritized",
]);
const onDemandStrategy = v.picklist(["lowest-price", "prioritized"]);

const instances = v.pipe(
  v.strictObject({
    /** One group for each kind of node, each with one instance type. */
    InstanceGroups: v.optional(
      v.pipe(
        v.array(
          v.strictObject({
            Name: v.optional(emrName(256)),
            InstanceRole: nodeRole,
            InstanceType: text,
            InstanceCount: whole(1),
            Market: v.optional(v.picklist(["ON_DEMAND", "SPOT"])),
            BidPrice: v.optional(text),
            EbsConfiguration: v.optional(ebsConfiguration),
            CustomAmiId: v.optional(text),
          }),
        ),
        v.minLength(1),
      ),
    ),
    /** One fleet for each kind of node, each with several instance types. */
    InstanceFleets: v.optional(
      v.pipe(
        v.array(
          v.strictObject({
            Name: v.optional(emrName(256)),
            InstanceFleetType: nodeRole,
            TargetOnDemandCapacity: v.optional(whole(0)),
            TargetSpotCapacity: v.optional(whole(0)),
            InstanceTypeConfigs: v.optional(
              v.array(
                v.strictObject({
                  InstanceType: text,
                  WeightedCapacity: v.optional(whole(0)),
                  BidPrice: v.optional(text),
                  BidPriceAsPercentageOfOnDemandPrice: v.optional(
                    v.pipe(v.number(), v.minValue(0)),
                  ),
                  EbsConfiguration: v.optional(ebsConfiguration),
                  CustomAmiId: v.optional(text),
                  Priority: v.optional(v.pipe(v.number(), v.minValue(0))),
                }),
              ),
            ),
            LaunchSpecifications: v.optional(
              v.strictObject({
                SpotSpecification: v.optional(
                  v.strictObject({
                    TimeoutDurationMinutes: whole(0),
                    TimeoutAction: v.picklist([
                      "SWITCH_TO_ON_DEMAND",
                      "TERMINATE_CLUSTER",
                    ]),
                    AllocationStrategy: v.optional(spotStrategy),
                  }),
                ),
                OnDemandSpecification: v.optional(
                  v.strictObject({
                    AllocationStrategy: onDemandStrategy,
                    CapacityReservationOptions:
                      v.optional(capacityReservations),
                  }),
                ),
              }),
            ),
            ResizeSpecifications: v.optional(
              v.strictObject({
                SpotResizeSpecification: v.optional(
                  v.strictObject({
                    TimeoutDurationMinutes: v.optional(whole(0)),
                    AllocationStrategy: v.optional(spotStrategy),
                  }),
                ),
                OnDemandResizeSpecification: v.optional(
                  v.strictObject({
                    TimeoutDurationMinutes: v.optional(whole(0)),
                    AllocationStrategy: v.optional(onDemandStrategy),
                    CapacityReservationOptions:
                      v.optional(capacityReservations),
                  }),
                ),
              }),
            ),
          }),
        ),
        v.minLength(1),
      ),
    ),
    Ec2KeyName: v.optional(text),
    /** The subnet of a cluster with groups. */
    Ec2SubnetId: v.optional(text),
    /** The subnets that EMR chooses from for a cluster with fleets. */
    Ec2SubnetIds: v.optional(v.pipe(v.array(text), v.minLength(1))),
    Placement: v.optional(
      v.strictObject({
        AvailabilityZone: v.optional(text),
        AvailabilityZones: v.optional(v.array(text)),
      }),
    ),
    EmrManagedMasterSecurityGroup: v.optional(text),
    EmrManagedSlaveSecurityGroup: v.optional(text),
    ServiceAccessSecurityGroup: v.optional(text),
    AdditionalMasterSecurityGroups: v.optional(v.array(text)),
    AdditionalSlaveSecurityGroups: v.optional(v.array(text)),
  }),
  v.check(
    (entry) => Boolean(entry.InstanceGroups) !== Boolean(entry.InstanceFleets),
    "Expected either InstanceGroups or InstanceFleets",
  ),
);

const logStreams = v.optional(v.array(v.picklist(["STDOUT", "STDERR"])));

const fixed = {
  Instances: instances,
  /** Such as `emr-7.9.0`. */
  ReleaseLabel: text,
  /** The name of the instance profile of the nodes. */
  JobFlowRole: text,
  /** The role that EMR uses in your account. */
  ServiceRole: text,
  /** The applications to install. */
  Applications: v.array(v.strictObject({ Name: text })),
  /** Scripts that run on each node before the applications start. */
  BootstrapActions: v.array(
    v.strictObject({
      Name: emrName(256),
      ScriptBootstrapAction: v.strictObject({ Path: text }),
    }),
  ),
  /** The S3 location of the logs. */
  LogUri: text,
  LogEncryptionKmsKeyId: text,
  /** The name of an `EMRSecurityConfiguration`. */
  SecurityConfiguration: text,
  ScaleDownBehavior: v.picklist(values.ScaleDownBehavior),
  CustomAmiId: text,
  RepoUpgradeOnBoot: v.picklist(values.RepoUpgradeOnBoot),
  OSReleaseLabel: text,
  /** In GiB. */
  EbsRootVolumeSize: whole(1),
  EbsRootVolumeIops: whole(1),
  EbsRootVolumeThroughput: whole(1),
  PlacementGroupConfigs: v.array(
    v.strictObject({
      InstanceRole: nodeRole,
      PlacementStrategy: v.optional(
        v.picklist(["SPREAD", "PARTITION", "CLUSTER", "NONE"]),
      ),
    }),
  ),
  MonitoringConfiguration: v.strictObject({
    CloudWatchLogConfiguration: v.optional(
      v.strictObject({
        Enabled: v.boolean(),
        LogGroupName: v.optional(text),
        LogStreamNamePrefix: v.optional(text),
        EncryptionKeyArn: v.optional(text),
        LogTypes: v.optional(
          v.strictObject({
            STEP_LOGS: logStreams,
            SPARK_DRIVER: logStreams,
            SPARK_EXECUTOR: logStreams,
          }),
        ),
      }),
    ),
    S3LoggingConfiguration: v.optional(
      v.strictObject({
        LogTypeUploadPolicy: v.optional(
          v.record(
            text,
            v.picklist(["emr-managed", "on-customer-s3only", "disabled"]),
          ),
        ),
      }),
    ),
  }),
  /** Whether Spark Connect sessions can use the cluster. */
  SessionEnabled: v.boolean(),
};

type Fixed = {
  [Name in keyof typeof fixed]: v.InferOutput<(typeof fixed)[Name]>;
};
type RequiredName =
  "Instances" | "ReleaseLabel" | "JobFlowRole" | "ServiceRole";

export type EMRClusterUpdateParams = {
  TerminationProtected: boolean;
  KeepJobFlowAliveWhenNoSteps?: true;
  UnhealthyNodeReplacement?: boolean;
  StepConcurrencyLevel?: number;
  Tags?: Tags;
};

export type EMRClusterCreateParams = { Name: string } & Pick<
  Fixed,
  RequiredName
> &
  Partial<Omit<Fixed, RequiredName>> &
  EMRClusterUpdateParams;

export type EMRClusterSchema = {
  Key: { Id: string };
  CreateParams: EMRClusterCreateParams;
  UpdateParams: EMRClusterUpdateParams;
  ReadResult: { ClusterArn: string; MasterPublicDnsName?: string };
};

const emrCluster = resource<EMRClusterSchema>({
  type: "aws/emr/EMRCluster",
  provider: "@notation/aws/resources/emr",
  deletes: "data in HDFS and unfinished steps",
  untested: true,
  // The instances use these.
  blocksDeleteOf: ["aws/ec2/EC2Subnet", "aws/ec2/EC2SecurityGroup"],
});

const fixedParam = (name: string) => () =>
  `EMR uses ${name} only when it starts the cluster, and a new cluster would lose the data in HDFS and stop the steps that run. Set ${name} back, or declare another cluster with its own ID and name.`;

const required = <Name extends RequiredName>(name: Name) =>
  ({
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: fixed[name],
    rejectReplace: fixedParam(name),
  }) as const;

const optional = <Name extends Exclude<keyof Fixed, RequiredName>>(
  name: Name,
) =>
  ({
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: fixed[name],
    rejectReplace: fixedParam(name),
  }) as const;

const emrClusterSchema = emrCluster.defineSchema({
  Id: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** Deploy refuses a name that another running cluster has. */
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: emrName(256),
    rejectReplace: fixedParam("Name"),
  },
  /** The nodes. Use `EMRManagedScalingPolicy` to change how many there are. */
  Instances: required("Instances"),
  /** Such as `emr-7.9.0`. */
  ReleaseLabel: required("ReleaseLabel"),
  /** The name of the instance profile of the nodes. */
  JobFlowRole: required("JobFlowRole"),
  /** The role that EMR uses in your account. */
  ServiceRole: required("ServiceRole"),
  /** Deploy can't delete the cluster until you deploy `false`. */
  TerminationProtected: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  /**
   * The cluster always stays on when it has no steps, because this resource
   * has none. Deploy turns this on again if someone turns it off.
   */
  KeepJobFlowAliveWhenNoSteps: {
    propertyType: "param",
    presence: "optional",
    value: v.literal(true),
    default: true,
  },
  /** Whether EMR replaces core nodes that no longer work. */
  UnhealthyNodeReplacement: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** How many steps can run at once. */
  StepConcurrencyLevel: {
    propertyType: "param",
    presence: "optional",
    value: whole(1, 256),
    default: 1,
  },
  /** EMR copies the tags to the instances. */
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
    default: {},
  },
  Applications: optional("Applications"),
  BootstrapActions: optional("BootstrapActions"),
  LogUri: optional("LogUri"),
  LogEncryptionKmsKeyId: optional("LogEncryptionKmsKeyId"),
  SecurityConfiguration: optional("SecurityConfiguration"),
  ScaleDownBehavior: optional("ScaleDownBehavior"),
  CustomAmiId: optional("CustomAmiId"),
  RepoUpgradeOnBoot: optional("RepoUpgradeOnBoot"),
  OSReleaseLabel: optional("OSReleaseLabel"),
  EbsRootVolumeSize: optional("EbsRootVolumeSize"),
  EbsRootVolumeIops: optional("EbsRootVolumeIops"),
  EbsRootVolumeThroughput: optional("EbsRootVolumeThroughput"),
  PlacementGroupConfigs: optional("PlacementGroupConfigs"),
  MonitoringConfiguration: optional("MonitoringConfiguration"),
  SessionEnabled: optional("SessionEnabled"),
  ClusterArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  /** The DNS name of the primary node. */
  MasterPublicDnsName: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * Untested. Replacement is disabled. An EMR cluster on EC2 instances that runs
 * until you remove it. It takes no steps, settings of applications, arguments
 * or Kerberos passwords, because they can hold secrets that would go into the
 * state as text. Deploy never turns off termination protection to delete a
 * cluster. It starts a new one if the cluster has terminated.
 *
 * Follows the blueprint `aws/emr/cluster` at version 1.0.0.
 */
export const EMRCluster = emrClusterSchema.defineOperations({
  // EMR accepts a name twice. The name is the only trace of a cluster that an
  // interrupted create made, so a second one could run without anyone knowing.
  create: async (params) => {
    const other = await findActive((cluster) => cluster.Name === params.Name);
    if (other) {
      throw new Error(
        `The EMR cluster ${other.Id} has the name ${params.Name}, and Notation can't confirm that this deployment created it. Choose another name, or terminate that cluster if it is yours and you don't need its data.`,
      );
    }
    const emr = emrClient();
    let Id: string | undefined;
    try {
      ({ JobFlowId: Id } = await emr.runJobFlow(createRequest(params)));
    } catch (error) {
      throw mapToStandardCreateError(error, {
        known: matchError(error, emr.runJobFlow),
      });
    }
    if (!Id) {
      throw new Error(
        `EMR returned no ID for the cluster ${params.Name}. Check the EMR console before you deploy again.`,
      );
    }
    return { Id };
  },

  // The params that can't change are left out.
  read: async ({ Id }, context) =>
    keepContext(context, async () => {
      const live = await findCluster(Id);
      if (isTerminated(live)) {
        // The cluster was there when this deploy began to wait, so it failed to
        // start. The next deploy starts another one.
        if (live && context?.waits) throw new Error(terminatedMessage(live));
        throw new ResourceNotFoundError("EMRCluster was not found");
      }
      const { State } = live!.Status;
      if (CHANGING.includes(State)) {
        throw waiting(`the cluster ${live!.Name}, which is ${State}`, context);
      }
      return {
        Id,
        // The schema refuses false, and deploy then sets true again.
        KeepJobFlowAliveWhenNoSteps: !live!.AutoTerminate as true,
        TerminationProtected: live!.TerminationProtected ?? false,
        UnhealthyNodeReplacement: live!.UnhealthyNodeReplacement,
        StepConcurrencyLevel: live!.StepConcurrencyLevel ?? 1,
        Tags: tagsOfList(live!.Tags, "Key", "Value"),
        ClusterArn: live!.ClusterArn,
        MasterPublicDnsName: live!.MasterPublicDnsName,
      };
    }),

  update: async ({ Id }, patch, params) => {
    const emr = emrClient();
    const JobFlowIds = [Id];
    try {
      // First, so that the cluster can't end before the other changes.
      if ("KeepJobFlowAliveWhenNoSteps" in patch) {
        await emr.setKeepJobFlowAliveWhenNoSteps({
          JobFlowIds,
          KeepJobFlowAliveWhenNoSteps: true,
        });
      }
      if ("TerminationProtected" in patch) {
        await emr.setTerminationProtection({
          JobFlowIds,
          TerminationProtected: params.TerminationProtected,
        });
      }
      if (
        "UnhealthyNodeReplacement" in patch &&
        params.UnhealthyNodeReplacement !== undefined
      ) {
        await emr.setUnhealthyNodeReplacement({
          JobFlowIds,
          UnhealthyNodeReplacement: params.UnhealthyNodeReplacement,
        });
      }
      if ("StepConcurrencyLevel" in patch) {
        await emr.modifyCluster({
          ClusterId: Id,
          StepConcurrencyLevel: params.StepConcurrencyLevel ?? 1,
        });
      }
      if ("Tags" in patch) {
        const live = await findCluster(Id);
        await replaceTags(
          tagsOfList(live?.Tags, "Key", "Value"),
          params.Tags ?? {},
          {
            untag: (TagKeys) => emr.removeTags({ ResourceId: Id, TagKeys }),
            tag: (tags) =>
              emr.addTags({
                ResourceId: Id,
                Tags: tagList(tags, "Key", "Value") ?? [],
              }),
          },
        );
      }
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: async ({ Id }, _state, context) =>
    keepContext(context, async () => {
      const live = await findCluster(Id);
      if (isTerminated(live)) return;
      if (live!.Status.State !== "TERMINATING" && !context?.terminated) {
        if (live!.TerminationProtected) {
          throw new ResourceDeletionRefusedError(
            `The EMR cluster ${live!.Name} has termination protection. Set TerminationProtected to false and deploy, then delete the cluster.`,
          );
        }
        const emr = emrClient();
        try {
          await emr.terminateJobFlows({ JobFlowIds: [Id] });
        } catch (error) {
          throw mapToStandardError(error, {
            known: matchError(error, emr.terminateJobFlows),
          });
        }
      }
      throw waiting(`EMR to terminate the cluster ${live!.Name}`, context, {
        terminated: true,
      });
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this EMRCluster would delete the data in HDFS and stop its steps.";
    }
    return desired &&
      previous.UnhealthyNodeReplacement !== undefined &&
      desired.UnhealthyNodeReplacement === undefined
      ? "EMR keeps UnhealthyNodeReplacement when your code leaves it out. Set it to the value that you want instead of removing it."
      : undefined;
  },
});

export type EMRClusterInstance = InstanceType<typeof EMRCluster>;

/** The states in which the cluster starts or ends. */
const CHANGING = ["STARTING", "BOOTSTRAPPING", "TERMINATING"];

function terminatedMessage({ Id, Name, Status }: LiveCluster): string {
  const { Code, Message } = Status.StateChangeReason ?? {};
  const details = (Status.ErrorDetails ?? []).map(
    ({ ErrorCode, ErrorMessage }) => `${ErrorCode}: ${ErrorMessage}`,
  );
  return `The EMR cluster ${Name} (${Id}) has the state ${Status.State}. ${[`${Code}: ${Message}`, ...details].join(" ")} Fix the cause, then deploy again to start another cluster.`;
}

function createRequest(params: EMRClusterCreateParams): RunJobFlowInput {
  const {
    Instances,
    TerminationProtected,
    KeepJobFlowAliveWhenNoSteps: _,
    UnhealthyNodeReplacement,
    Tags,
    ...rest
  } = params;
  return {
    ...rest,
    Instances: {
      ...Instances,
      KeepJobFlowAliveWhenNoSteps: true,
      TerminationProtected,
      UnhealthyNodeReplacement,
    },
    Tags: tagList(Tags, "Key", "Value"),
  };
}
