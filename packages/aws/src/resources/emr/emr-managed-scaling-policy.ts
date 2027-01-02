// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetManagedScalingPolicyOutput } from "@notation/blueprints-aws-emr";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings } from "src/resources/utils/settings";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";
import { emrClient } from "./client";
import { EMRCluster } from "./emr-cluster";
import { findCluster, isTerminated } from "./shared";

const values = (
  await optionalPackage(
    "emr",
    () => import("@notation/blueprints-aws-emr/managed-scaling-policy"),
  )
).values;

const units = v.pipe(v.number(), v.integer(), v.minValue(0));

const computeLimits = v.pipe(
  v.strictObject({
    UnitType: v.picklist(values["ComputeLimits.UnitType"]),
    MinimumCapacityUnits: units,
    MaximumCapacityUnits: units,
    /** By default the same as `MaximumCapacityUnits`. */
    MaximumOnDemandCapacityUnits: v.optional(units),
    /** By default the same as `MaximumCapacityUnits`. */
    MaximumCoreCapacityUnits: v.optional(units),
  }),
  v.check(
    (limits) => limits.MinimumCapacityUnits <= limits.MaximumCapacityUnits,
    "Expected MinimumCapacityUnits to be at most MaximumCapacityUnits",
  ),
);

type ComputeLimits = v.InferOutput<typeof computeLimits>;

export type EMRManagedScalingPolicyUpdateParams = {
  ComputeLimits: ComputeLimits;
  ScalingStrategy?: (typeof values.ScalingStrategy)[number];
  UtilizationPerformanceIndex?: number;
};

export type EMRManagedScalingPolicySchema = {
  Key: { ClusterId: string };
  CreateParams: { ClusterId: string } & EMRManagedScalingPolicyUpdateParams;
  UpdateParams: EMRManagedScalingPolicyUpdateParams;
  ReadResult: {};
};

const emrManagedScalingPolicy = resource<EMRManagedScalingPolicySchema>({
  type: "aws/emr/EMRManagedScalingPolicy",
  provider: "@notation/aws/resources/emr",
  deletes: false,
  untested: true,
  // PutManagedScalingPolicy replaces a policy that exists, whoever wrote it.
  requireCreateResult: true,
  // The policy belongs to the cluster, and is lost with it.
  blocksDeleteOf: [EMRCluster.type],
});

/**
 * Untested. Replacement is disabled. The limits within which EMR adds and
 * removes core and task nodes of a cluster. Create fails when the cluster has a
 * policy. Someone else's policy is overwritten only if they write it between
 * the read and the write of the create.
 *
 * Follows the blueprint `aws/emr/managed-scaling-policy` at version 1.0.0.
 */
export const EMRManagedScalingPolicy = emrManagedScalingPolicy
  .defineSchema({
    ClusterId: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
    },
    ComputeLimits: {
      propertyType: "param",
      presence: "required",
      value: computeLimits,
    },
    /** `ADVANCED` lets you set `UtilizationPerformanceIndex`. */
    ScalingStrategy: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(values.ScalingStrategy),
    },
    UtilizationPerformanceIndex: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100)),
    },
  } as const)
  .defineOperations({
    create: async (params) => {
      const { ClusterId } = params;
      if (await findPolicy(ClusterId)) {
        throw new Error(
          `The EMR cluster ${ClusterId} already has a managed scaling policy, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, remove the policy in EMR and deploy again.`,
        );
      }
      try {
        await putPolicy(params);
      } catch (error) {
        throw mapToStandardCreateError(error, { known: matchError(error) });
      }
    },

    read: async ({ ClusterId }, _context, params) => {
      const live = await findPolicy(ClusterId);
      if (!live) {
        throw new ResourceNotFoundError(
          "EMRManagedScalingPolicy was not found",
        );
      }
      return {
        ClusterId,
        ComputeLimits: observedLimits(live.ComputeLimits, params),
        ...observedSettings<Partial<EMRManagedScalingPolicyUpdateParams>>(
          ["ScalingStrategy", "UtilizationPerformanceIndex"],
          live as Partial<EMRManagedScalingPolicyUpdateParams>,
          params,
        ),
      };
    },

    // A put replaces the whole policy.
    update: async ({ ClusterId }, patch, params) => {
      const live = (await findPolicy(ClusterId)) ?? {};
      const unset = unsetSettings(
        patch,
        params,
        live as Partial<EMRManagedScalingPolicyUpdateParams>,
        // Only the strategy ADVANCED has an index.
        params.ScalingStrategy === "DEFAULT"
          ? []
          : ["ScalingStrategy", "UtilizationPerformanceIndex"],
      );
      try {
        await putPolicy({ ...params, ...unset, ClusterId });
      } catch (error) {
        throw explainUnsetSettings(
          mapToStandardError(error, { known: matchError(error) }),
          unset,
        );
      }
    },

    delete: async ({ ClusterId }) => {
      if (!(await findPolicy(ClusterId))) return;
      try {
        await emrClient().removeManagedScalingPolicy({ ClusterId });
      } catch (error) {
        // The cluster can terminate meanwhile, and its policy with it.
        if (isTerminated(await findCluster(ClusterId))) return;
        throw mapToStandardError(error, { known: matchError(error) });
      }
    },

    rejectChange: (previous, desired) => {
      if (!desired || isUnknownAfterApply(desired.ScalingStrategy)) {
        return undefined;
      }
      if (previous.ScalingStrategy && !desired.ScalingStrategy) {
        return 'AWS doesn\'t say how to remove ScalingStrategy. Set it to "DEFAULT" instead.';
      }
      if (
        previous.UtilizationPerformanceIndex !== undefined &&
        desired.UtilizationPerformanceIndex === undefined &&
        desired.ScalingStrategy !== "DEFAULT"
      ) {
        return 'AWS doesn\'t say how to remove UtilizationPerformanceIndex. Set it to another value, or set ScalingStrategy to "DEFAULT".';
      }
      return undefined;
    },
  });

export type EMRManagedScalingPolicyInstance = InstanceType<
  typeof EMRManagedScalingPolicy
>;

type LivePolicy = Partial<
  NonNullable<GetManagedScalingPolicyOutput["ManagedScalingPolicy"]>
>;

/** Returns the limits without those that EMR set to their default. */
function observedLimits(
  live: LivePolicy["ComputeLimits"],
  params: EMRManagedScalingPolicyUpdateParams | undefined,
) {
  if (!live) return undefined;
  const limits: Partial<ComputeLimits> = { ...live };
  for (const name of [
    "MaximumOnDemandCapacityUnits",
    "MaximumCoreCapacityUnits",
  ] as const) {
    if (
      params?.ComputeLimits?.[name] === undefined &&
      limits[name] === limits.MaximumCapacityUnits
    ) {
      delete limits[name];
    }
  }
  return limits as ComputeLimits;
}

/** Returns undefined when the cluster has no policy, or has terminated. */
async function findPolicy(ClusterId: string): Promise<LivePolicy | undefined> {
  const emr = emrClient();
  let policy: LivePolicy | undefined;
  try {
    policy = (await emr.getManagedScalingPolicy({ ClusterId }))
      .ManagedScalingPolicy;
  } catch (error) {
    // EMR has no error for a missing cluster, so the cluster says it.
    const known = matchError(error, emr.getManagedScalingPolicy);
    if (known?.kind !== "retry" && known?.kind !== "permission") {
      if (isTerminated(await findCluster(ClusterId))) return undefined;
    }
    throw mapToStandardError(error, { known });
  }
  if (!policy?.ComputeLimits) return undefined;
  return isTerminated(await findCluster(ClusterId)) ? undefined : policy;
}

const putPolicy = ({
  ClusterId,
  ...policy
}: EMRManagedScalingPolicySchema["CreateParams"]) =>
  emrClient().putManagedScalingPolicy({
    ClusterId,
    ManagedScalingPolicy: {
      ComputeLimits: policy.ComputeLimits,
      ScalingStrategy: policy.ScalingStrategy,
      UtilizationPerformanceIndex: policy.UtilizationPerformanceIndex,
    },
  });
