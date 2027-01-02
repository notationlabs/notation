// Checking level: untested
import {
  isPlainObject,
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  DescribeCapacityProvidersOutput,
  UpdateCapacityProviderInput,
} from "@notation/blueprints-aws-ecs";
import * as v from "valibot";
import { tagsValue } from "src/resources/tags";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { isSet } from "src/resources/utils/is-set";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import { tagList, tagsOfList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { ecsClient } from "./client";
import { arn, described, messageOf, text, whole, writeTags } from "./shared";

const values = (
  await optionalPackage(
    "ecs",
    () => import("@notation/blueprints-aws-ecs/capacity-provider"),
  )
).values;

const number = v.pipe(v.number(), v.minValue(0));
const count = whole(0);
const range = v.optional(
  v.strictObject({ min: v.optional(count), max: v.optional(count) }),
);
const numberRange = v.optional(
  v.strictObject({ min: v.optional(number), max: v.optional(number) }),
);
const atLeast = v.strictObject({ min: count, max: v.optional(count) });
const instanceTypes = v.optional(
  v.pipe(
    v.array(v.pipe(v.string(), v.maxLength(30), v.regex(/^[a-zA-Z0-9.*-]+$/))),
    v.maxLength(400),
  ),
);

const REQUIREMENTS =
  "managedInstancesProvider.instanceLaunchTemplate.instanceRequirements";

const settings = {
  AutoScalingGroupProvider: v.strictObject({
    autoScalingGroupArn: arn,
    managedScaling: v.optional(
      v.strictObject({
        status: v.optional(
          v.picklist(values["autoScalingGroupProvider.managedScaling.status"]),
        ),
        targetCapacity: v.optional(whole(1, 100)),
        minimumScalingStepSize: v.optional(whole(1, 10_000)),
        maximumScalingStepSize: v.optional(whole(1, 10_000)),
        instanceWarmupPeriod: v.optional(whole(0, 10_000)),
      }),
    ),
    managedTerminationProtection: v.optional(
      v.picklist(
        values["autoScalingGroupProvider.managedTerminationProtection"],
      ),
    ),
    managedDraining: v.optional(
      v.picklist(values["autoScalingGroupProvider.managedDraining"]),
    ),
  }),
  ManagedInstancesProvider: v.strictObject({
    /** The role with which ECS manages the instances. */
    infrastructureRoleArn: arn,
    instanceLaunchTemplate: v.strictObject({
      ec2InstanceProfileArn: arn,
      networkConfiguration: v.strictObject({
        subnets: v.pipe(v.array(text), v.minLength(1)),
        securityGroups: v.optional(v.array(text)),
      }),
      storageConfiguration: v.optional(
        v.strictObject({
          storageSizeGiB: v.optional(whole(10)),
          volumeType: v.optional(text),
          iops: v.optional(whole(1)),
          throughputMiBps: v.optional(whole(1)),
        }),
      ),
      localStorageConfiguration: v.optional(
        v.strictObject({ useLocalStorage: v.optional(v.boolean()) }),
      ),
      monitoring: v.optional(
        v.picklist(
          values["managedInstancesProvider.instanceLaunchTemplate.monitoring"],
        ),
      ),
      /** Can't change. */
      capacityOptionType: v.optional(
        v.picklist(
          values[
            "managedInstancesProvider.instanceLaunchTemplate.capacityOptionType"
          ],
        ),
      ),
      instanceMetadataTagsPropagation: v.optional(v.boolean()),
      /** Can't change. */
      fipsEnabled: v.optional(v.boolean()),
      /** Can't change. */
      nitroEnclavesEnabled: v.optional(v.boolean()),
      instanceRequirements: v.optional(
        v.strictObject({
          vCpuCount: atLeast,
          memoryMiB: atLeast,
          cpuManufacturers: v.optional(
            v.array(v.picklist(values[`${REQUIREMENTS}.cpuManufacturers`])),
          ),
          memoryGiBPerVCpu: numberRange,
          excludedInstanceTypes: instanceTypes,
          allowedInstanceTypes: instanceTypes,
          instanceGenerations: v.optional(
            v.array(v.picklist(values[`${REQUIREMENTS}.instanceGenerations`])),
          ),
          spotMaxPricePercentageOverLowestPrice: v.optional(count),
          maxSpotPriceAsPercentageOfOptimalOnDemandPrice: v.optional(count),
          onDemandMaxPricePercentageOverLowestPrice: v.optional(count),
          bareMetal: v.optional(
            v.picklist(values[`${REQUIREMENTS}.bareMetal`]),
          ),
          burstablePerformance: v.optional(
            v.picklist(values[`${REQUIREMENTS}.burstablePerformance`]),
          ),
          requireHibernateSupport: v.optional(v.boolean()),
          networkInterfaceCount: range,
          localStorage: v.optional(
            v.picklist(values[`${REQUIREMENTS}.localStorage`]),
          ),
          localStorageTypes: v.optional(
            v.array(v.picklist(values[`${REQUIREMENTS}.localStorageTypes`])),
          ),
          totalLocalStorageGB: numberRange,
          baselineEbsBandwidthMbps: range,
          acceleratorTypes: v.optional(
            v.array(v.picklist(values[`${REQUIREMENTS}.acceleratorTypes`])),
          ),
          acceleratorCount: range,
          acceleratorManufacturers: v.optional(
            v.array(
              v.picklist(values[`${REQUIREMENTS}.acceleratorManufacturers`]),
            ),
          ),
          acceleratorNames: v.optional(
            v.array(v.picklist(values[`${REQUIREMENTS}.acceleratorNames`])),
          ),
          acceleratorTotalMemoryMiB: range,
          networkBandwidthGbps: numberRange,
        }),
      ),
      capacityReservations: v.optional(
        v.strictObject({
          reservationGroupArn: v.optional(arn),
          reservationPreference: v.optional(
            v.picklist(
              values[
                "managedInstancesProvider.instanceLaunchTemplate.capacityReservations.reservationPreference"
              ],
            ),
          ),
        }),
      ),
    }),
    propagateTags: v.optional(
      v.picklist(values["managedInstancesProvider.propagateTags"]),
    ),
    infrastructureOptimization: v.optional(
      v.strictObject({
        /** In seconds. */
        scaleInAfter: v.optional(
          v.pipe(v.number(), v.integer(), v.minValue(-1)),
        ),
      }),
    ),
    autoRepairConfiguration: v.optional(
      v.strictObject({
        actionsStatus: v.optional(
          v.picklist(
            values[
              "managedInstancesProvider.autoRepairConfiguration.actionsStatus"
            ],
          ),
        ),
      }),
    ),
  }),
};

type Setting<Name extends keyof typeof settings> = v.InferOutput<
  (typeof settings)[Name]
>;

export type ECSCapacityProviderKey = { Name: string; Cluster?: string };

export type ECSCapacityProviderUpdateParams = {
  AutoScalingGroupProvider?: Setting<"AutoScalingGroupProvider">;
  ManagedInstancesProvider?: Setting<"ManagedInstancesProvider">;
  Tags?: Tags;
};

export type ECSCapacityProviderSchema = {
  Key: ECSCapacityProviderKey;
  CreateParams: ECSCapacityProviderKey & ECSCapacityProviderUpdateParams;
  UpdateParams: ECSCapacityProviderUpdateParams;
  ReadResult: { CapacityProviderArn: string };
};

const ecsCapacityProvider = resource<ECSCapacityProviderSchema>({
  type: "aws/ecs/ECSCapacityProvider",
  provider: "@notation/aws/resources/ecs",
  deletes: "the capacity of the services that use it",
  requireCreateResult: true,
  untested: true,
});

const fixedMessage = (name: string) =>
  `ECS can't change ${name} of a capacity provider, and a new one would take the capacity from the services that use this one. Set it back. To change it, declare another capacity provider with its own ID and name, move the services to it, and then remove this one.`;

const ecsCapacityProviderSchema = ecsCapacityProvider.defineSchema({
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^(?!aws|ecs|fargate)[A-Za-z0-9_-]{1,255}$/i,
        "Expected up to 255 letters, digits, - and _, not starting with aws, ecs or fargate",
      ),
    ),
    rejectReplace: () => fixedMessage("Name"),
  },
  /**
   * The cluster of a provider with `ManagedInstancesProvider`. Empty for an
   * Auto Scaling group, which every cluster can use.
   */
  Cluster: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    secondaryKey: true,
    default: "",
    value: v.string(),
    rejectReplace: () => fixedMessage("Cluster"),
  },
  /** An Auto Scaling group that ECS scales. Its ARN can't change. */
  AutoScalingGroupProvider: {
    propertyType: "param",
    presence: "optional",
    value: settings.AutoScalingGroupProvider,
  },
  /** EC2 instances that ECS starts and manages itself. */
  ManagedInstancesProvider: {
    propertyType: "param",
    presence: "optional",
    value: settings.ManagedInstancesProvider,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: tagsValue,
  },
  CapacityProviderArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

const OBSERVED = [
  "AutoScalingGroupProvider",
  "ManagedInstancesProvider",
] as const;

/**
 * Untested. Replacement is disabled. The EC2 instances that run the tasks of a
 * cluster, from an Auto Scaling group or from ECS Managed Instances. Create
 * fails if a capacity provider has the name.
 *
 * Follows the blueprint `aws/ecs/capacity-provider` at version 1.0.0.
 */
export const ECSCapacityProvider = ecsCapacityProviderSchema.defineOperations({
  create: async (params) => {
    if (await findProvider(params)) {
      throw new Error(
        `Refusing to take over an existing ${nameOf(params)}. Choose another name. If a deploy that was interrupted made it, you can also delete it in ECS.`,
      );
    }
    const ecs = ecsClient();
    try {
      await ecs.createCapacityProvider({
        name: params.Name,
        cluster: params.Cluster || undefined,
        autoScalingGroupProvider: params.AutoScalingGroupProvider,
        managedInstancesProvider: params.ManagedInstancesProvider,
        tags: tagList(params.Tags, "key", "value"),
      });
    } catch (error) {
      throw mapToStandardCreateError(error, {
        known: matchError(error, ecs.createCapacityProvider),
      });
    }
  },

  read: async (key, context, params) => {
    const live = await readProvider(key);
    checkSettled(key, live, context);
    return {
      Name: key.Name,
      Cluster: key.Cluster ?? "",
      ...observedSettings(OBSERVED, settingsOf(live, params), params),
      Tags: tagsOfList(live.tags, "key", "value"),
      CapacityProviderArn: live.capacityProviderArn,
    };
  },

  update: async (key, patch, params, _state, context) =>
    keepContext(context, async () => {
      const live = await readProvider(key);
      const name = nameOf(key);
      if (context?.updated) {
        if (
          live.updateStatus === "UPDATE_FAILED" &&
          !isStale(context, "failedBefore")
        ) {
          throw new Error(
            `ECS couldn't update ${name}. ${live.updateStatusReason ?? ""} Fix the cause, then deploy again.`,
          );
        }
        if (live.updateStatus === "UPDATE_FAILED" || isChanging(live)) {
          throw waiting(`ECS to update ${name}`, context);
        }
      } else if (OBSERVED.some((setting) => setting in patch)) {
        checkSettled(key, live, context);
        const fixed = changedFixed(settingsOf(live), params, true);
        if (fixed) throw new Error(fixedMessage(fixed));
        try {
          await ecsClient().updateCapacityProvider(
            updateRequest(key, live, params),
          );
        } catch (error) {
          throw mapToStandardError(error);
        }
        throw waiting(`ECS to update ${name}`, context, {
          updated: true,
          failedBefore: live.updateStatus === "UPDATE_FAILED",
          sentAt: Number(context?.waits ?? 0),
        });
      }
      if ("Tags" in patch) {
        await writeTags(live.capacityProviderArn, live.tags, params.Tags);
      }
    }),

  delete: async (key, _state, context) =>
    keepContext(context, async () => {
      const live = await findProvider(key);
      if (!live) return;
      const name = nameOf(key);
      if (context?.deleting) {
        if (
          live.updateStatus === "DELETE_FAILED" &&
          !isStale(context, "failedBefore")
        ) {
          throw new ResourceDeletionRefusedError(
            `ECS couldn't delete ${name}. ${live.updateStatusReason ?? ""} ${IN_USE}`,
          );
        }
        throw waiting(`ECS to delete ${name}`, context);
      }
      if (live.updateStatus === "DELETE_IN_PROGRESS") {
        throw waiting(`ECS to delete ${name}`, context, { deleting: true });
      }
      if (isChanging(live)) {
        throw waiting(`${name}, which is ${live.updateStatus}`, context);
      }
      const ecs = ecsClient();
      try {
        await ecs.deleteCapacityProvider({
          capacityProvider: key.Name,
          cluster: key.Cluster || undefined,
        });
      } catch (error) {
        const known = matchError(error, ecs.deleteCapacityProvider);
        if (known?.kind === "not found") return;
        if (known?.code === "UpdateInProgressException") {
          throw waiting(`ECS to finish another change of ${name}`, context);
        }
        if (known?.kind === "invalid input" || known?.kind === "unknown") {
          throw new ResourceDeletionRefusedError(
            `ECS refused to delete ${name}: ${messageOf(error)} ${IN_USE}`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
      throw waiting(`ECS to delete ${name}`, context, {
        deleting: true,
        failedBefore: live.updateStatus === "DELETE_FAILED",
        sentAt: Number(context?.waits ?? 0),
      });
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this capacity provider would take the capacity from the services that use it.";
    }
    if (!desired) return undefined;
    const fixed = changedFixed(previous, desired);
    if (fixed) return fixedMessage(fixed);
    for (const name of OBSERVED) {
      const removed = removedMember(previous[name], desired[name], name);
      if (removed) {
        return `AWS doesn't say what ECS does with ${removed} when an update leaves it out. Set the value that you want instead of removing it.`;
      }
    }
    return undefined;
  },

  deriveParams: ({ config }) => {
    const managed = isSet(config, "ManagedInstancesProvider");
    if (managed === isSet(config, "AutoScalingGroupProvider")) {
      throw new Error(
        "Set either AutoScalingGroupProvider or ManagedInstancesProvider.",
      );
    }
    if (managed !== isSet(config, "Cluster")) {
      throw new Error(
        managed
          ? "ManagedInstancesProvider needs Cluster, because only that cluster can use the capacity provider."
          : "Leave out Cluster. Every cluster can use a capacity provider with an Auto Scaling group, so name the provider in CapacityProviders of the cluster.",
      );
    }
    return {};
  },
});

export type ECSCapacityProviderInstance = InstanceType<
  typeof ECSCapacityProvider
>;

const IN_USE =
  "Remove the capacity provider from the strategies of all services and clusters, then try again.";

type Live = DescribeCapacityProvidersOutput["capacityProviders"][number];
type Settings = Pick<
  ECSCapacityProviderUpdateParams,
  "AutoScalingGroupProvider" | "ManagedInstancesProvider"
>;
type Context = Parameters<typeof waiting>[1];

const nameOf = ({ Name, Cluster }: ECSCapacityProviderKey) =>
  Cluster
    ? `the capacity provider ${Name} of the cluster ${Cluster}`
    : `the capacity provider ${Name}`;

/** Returns undefined for a deleted provider, which ECS can still return. */
async function findProvider(
  key: ECSCapacityProviderKey,
): Promise<Live | undefined> {
  const entries = await described(async () => {
    const { capacityProviders, failures } =
      await ecsClient().describeCapacityProviders({
        capacityProviders: [key.Name],
        cluster: key.Cluster || undefined,
        include: ["TAGS"],
      });
    return { entries: capacityProviders, failures };
  });
  return entries?.find(
    ({ name, status, updateStatus }) =>
      name === key.Name &&
      status !== "INACTIVE" &&
      updateStatus !== "DELETE_COMPLETE",
  );
}

async function readProvider(key: ECSCapacityProviderKey): Promise<Live> {
  const live = await findProvider(key);
  if (!live) {
    throw new ResourceNotFoundError("ECSCapacityProvider was not found");
  }
  return live;
}

const isChanging = ({ status, updateStatus }: Live) =>
  Boolean(updateStatus?.endsWith("_IN_PROGRESS")) ||
  status === "PROVISIONING" ||
  status === "DEPROVISIONING";

/** How often a read can still have the failure of an earlier change. */
const STALE_READS = 3;

const isStale = (context: Context, failure: string) =>
  Boolean(context?.[failure]) &&
  Number(context?.waits ?? 0) - Number(context?.sentAt ?? 0) <= STALE_READS;

/**
 * Waits for a change, and throws if the create failed. A provider whose update
 * or delete failed is settled, so that deploy can repair or delete it.
 */
function checkSettled(
  key: ECSCapacityProviderKey,
  live: Live,
  context: Context,
): void {
  if (live.updateStatus === "CREATE_FAILED") {
    throw new Error(
      `ECS couldn't create ${nameOf(key)}. ${live.updateStatusReason ?? ""} Fix the cause, delete the capacity provider in ECS and deploy again.`,
    );
  }
  if (isChanging(live)) {
    throw waiting(
      `${nameOf(key)}, which is ${live.updateStatus ?? live.status}`,
      context,
    );
  }
}

/** The members that only the create takes. */
const FIXED = [
  ["AutoScalingGroupProvider", "autoScalingGroupArn"],
  ["ManagedInstancesProvider", "instanceLaunchTemplate", "capacityOptionType"],
  ["ManagedInstancesProvider", "instanceLaunchTemplate", "fipsEnabled"],
  [
    "ManagedInstancesProvider",
    "instanceLaunchTemplate",
    "nitroEnclavesEnabled",
  ],
] as const;

const memberAt = (value: unknown, path: readonly string[]): unknown =>
  path.reduce<unknown>(
    (rest, name) =>
      isPlainObject(rest) ? (rest as Record<string, unknown>)[name] : rest,
    value,
  );

/**
 * Returns the path of a changed member that only the create takes. A read from
 * ECS doesn't have all of them, so `isRead` ignores the missing ones.
 */
function changedFixed(previous: Settings, desired: Settings, isRead = false) {
  for (const path of FIXED) {
    const before = memberAt(previous, path);
    const after = memberAt(desired, path);
    if (isUnknownAfterApply(before) || isUnknownAfterApply(after)) continue;
    if (isRead && before === undefined) continue;
    if (after !== undefined && !sameValue(before, after)) return path.join(".");
  }
  return undefined;
}

/**
 * Returns the live settings by the names of the params. With `params`, the
 * members that can't change have the values of config, because deploy couldn't
 * undo a difference.
 */
function settingsOf(live: Live, params?: Partial<Settings>): Settings {
  const result = structuredClone({
    AutoScalingGroupProvider: live.autoScalingGroupProvider,
    ManagedInstancesProvider: live.managedInstancesProvider,
  }) as Settings;
  if (!params) return result;
  for (const path of FIXED) {
    const parent = memberAt(result, path.slice(0, -1));
    const wanted = memberAt(params, path);
    if (isPlainObject(parent) && wanted !== undefined) {
      (parent as Record<string, unknown>)[path.at(-1)!] = wanted;
    }
  }
  return result;
}

/**
 * Returns the request with the live value of every member that config doesn't
 * set, because AWS doesn't say what an update does to a member that it leaves
 * out.
 */
function updateRequest(
  key: ECSCapacityProviderKey,
  live: Live,
  params: ECSCapacityProviderUpdateParams,
): UpdateCapacityProviderInput {
  const name = params.ManagedInstancesProvider
    ? "ManagedInstancesProvider"
    : "AutoScalingGroupProvider";
  const sent = structuredClone(
    settingsToSend<Settings>([name], settingsOf(live), {}, params),
  );
  for (const path of FIXED) {
    const parent = memberAt(sent, path.slice(0, -1));
    if (isPlainObject(parent)) {
      delete (parent as Record<string, unknown>)[path.at(-1)!];
    }
  }
  return {
    name: key.Name,
    cluster: key.Cluster || undefined,
    autoScalingGroupProvider: sent.AutoScalingGroupProvider,
    managedInstancesProvider: sent.ManagedInstancesProvider,
  };
}
