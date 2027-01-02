// Checking level: standard
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import type {
  CreateComputeEnvironmentInput,
  UpdateComputeEnvironmentInput,
} from "@notation/blueprints-aws-batch";
import { batchClient } from "src/resources/batch/client";
import {
  batchTagsValue,
  checkStatus,
  createError,
  deleteDisabled,
  nameValue,
  setTags,
  text,
  unlessMissing,
  wholeNumber,
} from "src/resources/batch/shared";
import { inConfigOrder } from "src/resources/utils/config-order";
import {
  onlyDeclared,
  removedMember,
} from "src/resources/utils/declared-members";
import { mapToStandardError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagMap, tagsOfMap, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";

const values = (
  await optionalPackage(
    "batch",
    () => import("@notation/blueprints-aws-batch/compute-environment"),
  )
).values;

const userdataType = v.optional(
  v.picklist(values["computeResources.launchTemplate.userdataType"]),
);

const launchTemplate = {
  launchTemplateId: v.optional(text),
  launchTemplateName: v.optional(text),
  version: v.optional(text),
  userdataType,
};

const computeResources = v.strictObject({
  type: v.picklist(values["computeResources.type"]),
  allocationStrategy: v.optional(
    v.picklist(values["computeResources.allocationStrategy"]),
  ),
  minvCpus: v.optional(wholeNumber(0)),
  maxvCpus: wholeNumber(0),
  instanceTypes: v.optional(v.array(text)),
  imageId: v.optional(text),
  subnets: v.optional(v.array(text)),
  securityGroupIds: v.optional(v.array(text)),
  ec2KeyPair: v.optional(text),
  instanceRole: v.optional(text),
  tags: v.optional(v.record(v.string(), v.string())),
  placementGroup: v.optional(text),
  bidPercentage: v.optional(wholeNumber(1, 100)),
  spotIamFleetRole: v.optional(text),
  launchTemplate: v.optional(
    v.strictObject({
      ...launchTemplate,
      overrides: v.optional(
        v.array(
          v.strictObject({
            ...launchTemplate,
            targetInstanceTypes: v.optional(v.array(text)),
          }),
        ),
      ),
    }),
  ),
  ec2Configuration: v.optional(
    v.array(
      v.strictObject({
        imageType: text,
        imageIdOverride: v.optional(text),
        imageKubernetesVersion: v.optional(text),
      }),
    ),
  ),
  scalingPolicy: v.optional(
    v.strictObject({ minScaleDownDelayMinutes: v.optional(wholeNumber(0)) }),
  ),
  managedInstancesProvider: v.optional(
    v.strictObject({
      propagateTags: v.optional(text),
      infrastructureRoleArn: text,
      instanceLaunchTemplate: v.strictObject({
        ec2InstanceProfileArn: text,
        networkConfiguration: v.strictObject({
          subnets: v.array(text),
          securityGroups: v.array(text),
        }),
        instanceRequirements: v.optional(
          v.strictObject({ allowedInstanceTypes: v.optional(v.array(text)) }),
        ),
        capacityOptionType: v.optional(text),
        storageConfiguration: v.optional(
          v.strictObject({ storageSizeGiB: v.optional(wholeNumber(1)) }),
        ),
        monitoring: v.optional(text),
        fipsEnabled: v.optional(v.boolean()),
        capacityReservations: v.optional(
          v.strictObject({
            reservationGroupArn: v.optional(text),
            reservationPreference: v.optional(text),
          }),
        ),
        instanceMetadataTagsPropagation: v.optional(v.boolean()),
        localStorageConfiguration: v.optional(
          v.strictObject({ useLocalStorage: v.optional(v.boolean()) }),
        ),
      }),
      infrastructureOptimization: v.optional(
        v.strictObject({ scaleInAfter: v.optional(v.number()) }),
      ),
    }),
  ),
  capacityTags: v.optional(batchTagsValue),
});

const eksConfiguration = v.strictObject({
  eksClusterArn: text,
  kubernetesNamespace: text,
  accessEntry: v.optional(
    v.strictObject({
      desiredState: v.picklist(
        values["eksConfiguration.accessEntry.desiredState"],
      ),
    }),
  ),
});

const updatePolicy = v.strictObject({
  terminateJobsOnUpdate: v.boolean(),
  jobExecutionTimeoutMinutes: wholeNumber(1, 7200),
});

const ecsSettings = v.strictObject({
  containerInsights: v.picklist(values["ecsSettings.containerInsights"]),
});

export type BatchComputeResources = v.InferOutput<typeof computeResources>;

export type BatchComputeEnvironmentUpdateParams = {
  State?: (typeof values)["state"][number];
  UnmanagedvCpus?: number;
  ComputeResources?: BatchComputeResources;
  ServiceRole?: string;
  EksConfiguration?: v.InferOutput<typeof eksConfiguration>;
  EcsSettings?: v.InferOutput<typeof ecsSettings>;
  UpdatePolicy?: v.InferOutput<typeof updatePolicy>;
  Tags?: Tags;
};

export type BatchComputeEnvironmentCreateParams =
  BatchComputeEnvironmentUpdateParams & {
    ComputeEnvironmentName: string;
    Type: (typeof values)["type"][number];
  };

export type BatchComputeEnvironmentSchema = {
  Key: { ComputeEnvironmentArn: string };
  CreateParams: BatchComputeEnvironmentCreateParams;
  UpdateParams: BatchComputeEnvironmentUpdateParams;
  ReadResult: { EcsClusterArn?: string };
};

const batchComputeEnvironment = resource<BatchComputeEnvironmentSchema>({
  type: "aws/batch/BatchComputeEnvironment",
  provider: "@notation/aws/resources/batch",
  deletes: "running jobs",
});

const batchComputeEnvironmentSchema = batchComputeEnvironment.defineSchema({
  ComputeEnvironmentArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  ComputeEnvironmentName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: nameValue,
  },
  /** Batch runs the instances of a `MANAGED` environment, and you run those of an `UNMANAGED` one. */
  Type: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.type),
  },
  /** With `DISABLED`, running jobs go on, but no more jobs start. */
  State: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.state),
    default: "ENABLED",
  },
  UnmanagedvCpus: {
    propertyType: "param",
    presence: "optional",
    value: wholeNumber(0),
  },
  /**
   * The capacity of a managed environment. `desiredvCpus` is left out, because
   * Batch changes it all the time.
   */
  ComputeResources: {
    propertyType: "param",
    presence: "optional",
    value: computeResources,
  },
  /** The role that Batch uses. Batch has its own one for a managed environment. */
  ServiceRole: { propertyType: "param", presence: "optional", value: text },
  EksConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: eksConfiguration,
  },
  EcsSettings: {
    propertyType: "param",
    presence: "optional",
    value: ecsSettings,
  },
  /**
   * What happens to running jobs when an update replaces EC2 instances. Batch
   * only takes it with an update, so the deploy after the create sets it.
   */
  UpdatePolicy: {
    propertyType: "param",
    presence: "optional",
    value: updatePolicy,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: batchTagsValue,
    default: {},
  },
  EcsClusterArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * The capacity on which AWS Batch runs jobs. Create fails when the name is
 * taken. Delete refuses while a queue uses the environment, then disables it
 * and waits until it is gone.
 *
 * Follows the blueprint `aws/batch/compute-environment` at version 1.0.0.
 */
export const BatchComputeEnvironment =
  batchComputeEnvironmentSchema.defineOperations({
    create: async (params) => {
      const { ComputeEnvironmentName: name, State } = params;
      const refusal = fargatePolicy(params);
      if (refusal) throw new Error(refusal);
      if (State === "DISABLED") {
        throw new Error(
          `AWS Batch can't create ${name} as DISABLED. Deploy it without State first, then set State to DISABLED and deploy again.`,
        );
      }
      try {
        const { computeEnvironmentArn } =
          await batchClient().createComputeEnvironment({
            computeEnvironmentName: name,
            type: params.Type,
            state: "ENABLED",
            unmanagedvCpus: params.UnmanagedvCpus,
            computeResources: params.ComputeResources,
            serviceRole: params.ServiceRole,
            eksConfiguration: params.EksConfiguration,
            ecsSettings: params.EcsSettings,
            tags: tagMap(params.Tags),
          } satisfies CreateComputeEnvironmentInput);
        if (!computeEnvironmentArn) {
          throw new Error(
            `AWS Batch returned no ARN for ${name}. Check the compute environment in AWS before you deploy again.`,
          );
        }
        return { ComputeEnvironmentArn: computeEnvironmentArn };
      } catch (error) {
        throw createError(error, "compute environment", name);
      }
    },

    // The name and the type are left out, because Batch can't change them.
    read: async (key, context, params) => {
      const output = await describe(key.ComputeEnvironmentArn);
      checkStatus(nameOf(key), output, context);
      const { eksConfiguration, updatePolicy } = output;
      return {
        ...key,
        ...settingsOf(output, params),
        EksConfiguration: onlyDeclared(
          eksConfiguration,
          params?.EksConfiguration,
        ),
        UpdatePolicy: onlyDeclared(updatePolicy, params?.UpdatePolicy),
        EcsClusterArn: output.ecsClusterArn,
        Tags: tagsOfMap(output.tags),
      };
    },

    update: async (key, patch, params, _state, context) =>
      keepContext(context, async () => {
        const current = await describe(key.ComputeEnvironmentArn);
        // A change is refused while another one runs. An INVALID environment
        // can be repaired by an update.
        if (current.status !== "INVALID" || context?.updated) {
          checkStatus(nameOf(key), current, context);
        }
        if (!context?.updated) {
          const request = changes(current, patch, params);
          if (request) {
            try {
              await batchClient().updateComputeEnvironment({
                computeEnvironment: key.ComputeEnvironmentArn,
                ...request,
              });
            } catch (error) {
              throw mapToStandardError(error);
            }
            throw waiting(`AWS Batch to update ${nameOf(key)}`, context, {
              updated: true,
            });
          }
        }
        if ("Tags" in patch) {
          await setTags(key.ComputeEnvironmentArn, current.tags, params.Tags);
        }
      }),

    delete: (key, _state, context) =>
      keepContext(context, () => {
        const computeEnvironment = key.ComputeEnvironmentArn;
        return deleteDisabled(nameOf(key), context, {
          read: () => unlessMissing(describe(computeEnvironment)),
          disable: async () => {
            await refuseInUse(computeEnvironment);
            await batchClient().updateComputeEnvironment({
              computeEnvironment,
              state: "DISABLED",
            });
          },
          delete: () =>
            batchClient().deleteComputeEnvironment({ computeEnvironment }),
        });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing the compute environment would end its running jobs, and its queues couldn't start jobs until the new one is ready. Declare another compute environment with a new ID and name, move the queues to it, then remove this one.";
      }
      return desired && rejectedSetting(previous, desired);
    },
  });

export type BatchComputeEnvironmentInstance = InstanceType<
  typeof BatchComputeEnvironment
>;

type Params = BatchComputeEnvironmentUpdateParams;
type Description = Awaited<ReturnType<typeof describe>>;

const nameOf = (key: { ComputeEnvironmentArn: string }) =>
  key.ComputeEnvironmentArn.split("/").pop()!;

async function describe(arn: string) {
  let found;
  try {
    found = await batchClient().describeComputeEnvironments({
      computeEnvironments: [arn],
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
  const entry = found.computeEnvironments?.[0];
  if (!entry || entry.status === "DELETED") {
    throw new ResourceNotFoundError("The compute environment was not found");
  }
  return entry;
}

const maps = ["tags", "capacityTags"];

/** The settings that an update can change, as config would declare them. */
function settingsOf(output: Description, params: Partial<Params> | undefined) {
  return {
    State: output.state,
    // Batch fills in values that config left out, and the blueprint doesn't
    // list them all. So only the members that config sets are compared.
    UnmanagedvCpus:
      params?.UnmanagedvCpus === undefined ? undefined : output.unmanagedvCpus,
    ServiceRole: serviceRoleOf(output.serviceRole, params?.ServiceRole),
    EcsSettings: onlyDeclared(output.ecsSettings, params?.EcsSettings),
    ComputeResources: resourcesOf(output, params?.ComputeResources),
  };
}

function resourcesOf(
  { computeResources }: Description,
  declared: BatchComputeResources | undefined,
) {
  if (!computeResources || !declared) return undefined;
  const { desiredvCpus: _, ...read } = computeResources;
  return inConfigOrder(onlyDeclared(read, declared, maps) ?? {}, declared, [
    "subnets",
    "securityGroupIds",
    "managedInstancesProvider.instanceLaunchTemplate.networkConfiguration.subnets",
    "managedInstancesProvider.instanceLaunchTemplate.networkConfiguration.securityGroups",
  ]) as BatchComputeResources;
}

/** Batch takes the name of a role, and returns its ARN. */
const serviceRoleOf = (
  read: string | undefined,
  declared: string | undefined,
) =>
  declared === undefined ||
  (!declared.startsWith("arn:") && read?.endsWith(`/${declared}`))
    ? declared
    : read;

/**
 * Returns the settings to send, or undefined if none differs. A request with
 * an unchanged subnet or instance type can still replace instances, so each
 * member of `computeResources` is only sent if it differs.
 */
function changes(
  current: Description,
  patch: Partial<Params>,
  params: Params,
): Omit<UpdateComputeEnvironmentInput, "computeEnvironment"> | undefined {
  const live = settingsOf(current, params);
  const request: Omit<UpdateComputeEnvironmentInput, "computeEnvironment"> = {};
  const wanted = params.State ?? "ENABLED";
  if (live.State !== wanted) request.state = wanted;
  if (!sameValue(live.UnmanagedvCpus, params.UnmanagedvCpus)) {
    request.unmanagedvCpus = params.UnmanagedvCpus;
  }
  if (live.ServiceRole !== params.ServiceRole) {
    request.serviceRole = params.ServiceRole;
  }
  if (!sameValue(live.EcsSettings, params.EcsSettings)) {
    request.ecsSettings = params.EcsSettings;
  }
  const accessEntry = params.EksConfiguration?.accessEntry;
  if (
    accessEntry &&
    accessEntry.desiredState !==
      current.eksConfiguration?.accessEntry?.desiredState
  ) {
    request.eksConfiguration = { accessEntry };
  }
  const resources = resourceChanges(current, live.ComputeResources, params);
  if (Object.keys(resources).length > 0) request.computeResources = resources;
  const settings = Object.keys(request).length > 0;
  if (params.UpdatePolicy && (settings || "UpdatePolicy" in patch)) {
    request.updatePolicy = params.UpdatePolicy;
  } else if ("UpdatePolicy" in patch) {
    // The values that Batch uses for an environment without a policy.
    request.updatePolicy = {
      terminateJobsOnUpdate: false,
      jobExecutionTimeoutMinutes: 30,
    };
  }
  return Object.keys(request).length > 0 ? request : undefined;
}

function resourceChanges(
  current: Description,
  live: BatchComputeResources | undefined,
  { ComputeResources }: Params,
): NonNullable<UpdateComputeEnvironmentInput["computeResources"]> {
  const {
    spotIamFleetRole: _,
    managedInstancesProvider,
    allocationStrategy,
    ...rest
  }: Partial<BatchComputeResources> = ComputeResources ?? {};
  // The update doesn't take BEST_FIT, and `rejectChange` refuses a change to
  // it.
  const wanted = {
    ...rest,
    ...(allocationStrategy === "BEST_FIT" ? {} : { allocationStrategy }),
    managedInstancesProvider: managedInstancesProvider && {
      ...managedInstancesProvider,
      instanceLaunchTemplate: updatable(
        managedInstancesProvider.instanceLaunchTemplate,
      ),
    },
  };
  const liveProvider = live?.managedInstancesProvider;
  const found: Record<string, unknown> = {
    ...live,
    managedInstancesProvider: liveProvider && {
      ...liveProvider,
      instanceLaunchTemplate: updatable(
        liveProvider.instanceLaunchTemplate ?? {},
      ),
    },
  };
  const changed = Object.fromEntries(
    Object.entries(wanted).filter(
      ([name, value]) => value !== undefined && !sameValue(value, found[name]),
    ),
  );
  const { imageId, launchTemplate } = current.computeResources ?? {};
  return {
    ...changed,
    // An empty value removes these two.
    ...(imageId && !rest.imageId ? { imageId: "" } : {}),
    ...(launchTemplate && !rest.launchTemplate
      ? { launchTemplate: { launchTemplateId: "" } }
      : {}),
  };
}

/** Leaves out the members that UpdateComputeEnvironment doesn't take. */
const updatable = <
  T extends { capacityOptionType?: unknown; fipsEnabled?: unknown },
>({
  capacityOptionType: _type,
  fipsEnabled: _fips,
  ...rest
}: T) => rest;

/** Batch disables nothing by itself, so a refused delete would stop the queues. */
async function refuseInUse(arn: string): Promise<void> {
  const queues: string[] = [];
  let nextToken: string | undefined;
  do {
    const page = await batchClient().describeJobQueues({ nextToken });
    for (const queue of page.jobQueues ?? []) {
      if (
        queue.status !== "DELETED" &&
        queue.computeEnvironmentOrder?.some(
          (entry) => entry.computeEnvironment === arn,
        )
      ) {
        queues.push(queue.jobQueueName ?? "a queue");
      }
    }
    nextToken = page.nextToken || undefined;
  } while (nextToken);
  if (queues.length > 0) {
    throw new Error(
      `These job queues still use the compute environment: ${queues.join(", ")}. Move them to another one before you delete it.`,
    );
  }
}

// Members that AWS Batch only takes when it creates the environment.
const createOnly = [
  ["ComputeResources", "spotIamFleetRole"],
  [
    "ComputeResources",
    "managedInstancesProvider",
    "instanceLaunchTemplate",
    "capacityOptionType",
  ],
  [
    "ComputeResources",
    "managedInstancesProvider",
    "instanceLaunchTemplate",
    "fipsEnabled",
  ],
  ["EksConfiguration", "eksClusterArn"],
  ["EksConfiguration", "kubernetesNamespace"],
];

const isFargate = (type: unknown) =>
  type === "FARGATE" || type === "FARGATE_SPOT";

const fargatePolicy = ({ ComputeResources, UpdatePolicy }: Params) =>
  UpdatePolicy && isFargate(ComputeResources?.type)
    ? "AWS Batch has no UpdatePolicy for a Fargate compute environment. Remove it."
    : undefined;

/**
 * Whether the type changes in a way that Batch refuses. It changes between EC2
 * and Spot, but not for Fargate or ECS Managed Instances.
 */
function typeIsFixed(previous: Partial<Params>, desired: Params): boolean {
  const path = ["ComputeResources", "type"];
  return (
    changed(path, previous, desired) &&
    [previous, desired].some((params) => {
      const type = memberAt(params, path);
      return isFargate(type) || type === "ECS_MANAGED_INSTANCES";
    })
  );
}

function strategyIsFixed(previous: Partial<Params>, desired: Params): boolean {
  const path = ["ComputeResources", "allocationStrategy"];
  return (
    changed(path, previous, desired) &&
    [previous, desired].some((params) => memberAt(params, path) === "BEST_FIT")
  );
}

function rejectedSetting(
  previous: Partial<Params>,
  desired: Params,
): string | undefined {
  const fixed = typeIsFixed(previous, desired)
    ? "ComputeResources.type"
    : strategyIsFixed(previous, desired)
      ? "ComputeResources.allocationStrategy"
      : createOnly.find((path) => changed(path, previous, desired))?.join(".");
  if (fixed) {
    return `AWS Batch can't change ${fixed} of this compute environment. Declare another compute environment with a new ID and name, and move the queues to it.`;
  }
  const refusal = fargatePolicy(desired);
  if (refusal) return refusal;
  const removed = removedMember(pick(previous), pick(desired), {
    maps,
    resets: [
      "ComputeResources.imageId",
      "ComputeResources.launchTemplate",
      "ComputeResources.launchTemplate.launchTemplateId",
      "ComputeResources.launchTemplate.launchTemplateName",
    ],
  });
  return (
    removed &&
    `AWS Batch has no documented way to reset ${removed}. Set it to the value that you want instead of removing it.`
  );
}

const pick = ({
  UnmanagedvCpus,
  ComputeResources,
  ServiceRole,
  EksConfiguration,
  EcsSettings,
}: Partial<Params>) => ({
  UnmanagedvCpus,
  ComputeResources,
  ServiceRole,
  EksConfiguration,
  EcsSettings,
});

const memberAt = (value: unknown, path: string[]): unknown =>
  path.reduce<unknown>(
    (rest, name) =>
      isUnknownAfterApply(rest)
        ? rest
        : (rest as Record<string, unknown> | undefined)?.[name],
    value,
  );

function changed(path: string[], previous: unknown, desired: unknown) {
  const next = memberAt(desired, path);
  return !isUnknownAfterApply(next) && memberAt(previous, path) !== next;
}
