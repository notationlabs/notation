// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { keepContext, waiting } from "src/resources/utils/wait";
import { AutoScalingGroup } from "./auto-scaling-group";
import { autoScalingClient } from "./client";
import { inGroup } from "./shared";

const values = (
  await optionalPackage(
    "auto-scaling",
    () => import("@notation/blueprints-aws-auto-scaling/warm-pool"),
  )
).values;

const count = v.pipe(v.number(), v.integer(), v.minValue(0));
const reusePolicy = v.strictObject({ ReuseOnScaleIn: v.boolean() });

export type AutoScalingWarmPoolKey = { AutoScalingGroupName: string };

export type AutoScalingWarmPoolUpdateParams = {
  MaxGroupPreparedCapacity?: number | null;
  MinSize?: number;
  PoolState?: (typeof values)["PoolState"][number];
  InstanceReusePolicy?: v.InferOutput<typeof reusePolicy>;
};

export type AutoScalingWarmPoolCreateParams = AutoScalingWarmPoolKey &
  AutoScalingWarmPoolUpdateParams;

export type AutoScalingWarmPoolSchema = {
  Key: AutoScalingWarmPoolKey;
  CreateParams: AutoScalingWarmPoolCreateParams;
  UpdateParams: AutoScalingWarmPoolUpdateParams;
  ReadResult: {};
};

const autoScalingWarmPool = resource<AutoScalingWarmPoolSchema>({
  type: "aws/auto-scaling/AutoScalingWarmPool",
  provider: "@notation/aws/resources/auto-scaling",
  deletes: "instances in the warm pool",
  requireCreateResult: true,
  untested: true,
  // The delete of a group fails while the group has a warm pool.
  blocksDeleteOf: [AutoScalingGroup.type],
});

const autoScalingWarmPoolSchema = autoScalingWarmPool.defineSchema({
  AutoScalingGroupName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
    rejectReplace: () =>
      "A warm pool belongs to one group. Declare another warm pool with a new ID for the other group, and then remove this one.",
  },
  /**
   * How many instances the group and the pool have together. Without it, AWS
   * uses the maximum size of the group.
   */
  MaxGroupPreparedCapacity: {
    propertyType: "param",
    presence: "optional",
    value: v.nullable(count),
    default: null,
  },
  /** How many instances the pool always keeps. */
  MinSize: {
    propertyType: "param",
    presence: "optional",
    value: count,
    default: 0,
  },
  /** The state in which the instances of the pool wait. */
  PoolState: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.PoolState),
    default: "Stopped",
  },
  /** Whether an instance goes back to the pool when the group gets smaller. */
  InstanceReusePolicy: {
    propertyType: "param",
    presence: "optional",
    value: reusePolicy,
  },
} as const);

/**
 * Untested. Replacement is disabled. Instances that are prepared to join an Auto
 * Scaling group quickly. Deploy looks for a warm pool of the group first, and
 * refuses to take it over. If someone else makes one between that read and the
 * create, deploy overwrites it.
 *
 * Follows the blueprint `aws/auto-scaling/warm-pool` at version 1.0.0.
 */
export const AutoScalingWarmPool = autoScalingWarmPoolSchema.defineOperations({
  create: async (params, context) =>
    keepContext(context, async () => {
      const name = params.AutoScalingGroupName;
      const live = await describe(name);
      if (live?.Status) throw deleting(name, context);
      if (live) {
        throw new Error(
          `The Auto Scaling group ${name} already has a warm pool, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the pool. Check it in EC2, and delete it only if it is yours.`,
        );
      }
      try {
        await autoScalingClient().putWarmPool(request(name, params));
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    }),

  read: async (key, context, params) => {
    const name = key.AutoScalingGroupName;
    const live = await readPool(name);
    if (live.Status) throw deleting(name, context);
    const capacity = live.MaxGroupPreparedCapacity;
    return {
      ...key,
      MaxGroupPreparedCapacity:
        capacity === undefined || capacity < 0 ? null : capacity,
      MinSize: live.MinSize ?? 0,
      PoolState: live.PoolState ?? "Stopped",
      ...(params?.InstanceReusePolicy && {
        InstanceReusePolicy: {
          ReuseOnScaleIn: live.InstanceReusePolicy?.ReuseOnScaleIn ?? false,
        },
      }),
    };
  },

  update: async (key, _patch, params, _state, context) => {
    const name = key.AutoScalingGroupName;
    // PutWarmPool would make a pool that is gone again.
    const live = await readPool(name);
    if (live.Status) throw deleting(name, context);
    const ReuseOnScaleIn =
      params.InstanceReusePolicy?.ReuseOnScaleIn ??
      live.InstanceReusePolicy?.ReuseOnScaleIn;
    try {
      // It isn't documented what AWS does with a setting that a request leaves
      // out, so the request has all of them.
      await autoScalingClient().putWarmPool({
        ...request(name, params),
        InstanceReusePolicy:
          ReuseOnScaleIn === undefined ? undefined : { ReuseOnScaleIn },
      });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: (key, _state, context) =>
    keepContext(context, async () => {
      const name = key.AutoScalingGroupName;
      const live = await describe(name);
      if (!live) return;
      if (!live.Status && !context?.deleted) {
        try {
          // Without ForceDelete, AWS waits for lifecycle hooks.
          await autoScalingClient().deleteWarmPool({
            AutoScalingGroupName: name,
          });
        } catch (error) {
          const known = matchError(error);
          if (known?.kind === "refused") {
            throw new ResourceDeletionRefusedError(
              `AWS refused to delete the warm pool of ${name}: ${(error as Error).message}`,
              { cause: error },
            );
          }
          throw mapToStandardError(error, { known });
        }
      }
      throw deleting(name, context);
    }),

  rejectChange: (previous, desired) =>
    desired &&
    previous.InstanceReusePolicy !== undefined &&
    desired.InstanceReusePolicy === undefined
      ? "AWS doesn't say how to remove InstanceReusePolicy. Set ReuseOnScaleIn to false instead."
      : undefined,
});

export type AutoScalingWarmPoolInstance = InstanceType<
  typeof AutoScalingWarmPool
>;

const deleting = (name: string, context: Parameters<typeof waiting>[1]) =>
  waiting(`AWS to delete the warm pool of ${name}`, context, { deleted: true });

const request = (name: string, params: AutoScalingWarmPoolUpdateParams) => ({
  AutoScalingGroupName: name,
  // AWS takes -1 for a pool without a capacity of its own.
  MaxGroupPreparedCapacity: params.MaxGroupPreparedCapacity ?? -1,
  MinSize: params.MinSize ?? 0,
  PoolState: params.PoolState ?? "Stopped",
  InstanceReusePolicy: params.InstanceReusePolicy,
});

/** Returns undefined if the group has no warm pool, or is gone itself. */
const describe = async (name: string) =>
  (
    await inGroup(name, () =>
      autoScalingClient().describeWarmPool({ AutoScalingGroupName: name }),
    )
  )?.WarmPoolConfiguration;

async function readPool(name: string) {
  const live = await describe(name);
  if (!live) throw new ResourceNotFoundError("The warm pool was not found");
  return live;
}
