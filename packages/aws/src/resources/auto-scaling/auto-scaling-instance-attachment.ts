// Checking level: untested
import * as v from "valibot";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { change } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { checkCreated, createdKey } from "src/resources/utils/finish-create";
import { finishLongCreate } from "src/resources/utils/finish-long-create";
import { keepContext, waiting } from "src/resources/utils/wait";
import { AutoScalingGroup } from "./auto-scaling-group";
import { autoScalingClient } from "./client";

const KIND = "attachment";

export type AutoScalingInstanceAttachmentKey = {
  AutoScalingGroupName: string;
  InstanceId: string;
};

export type AutoScalingInstanceAttachmentUpdateParams = {
  ProtectedFromScaleIn: boolean;
};

export type AutoScalingInstanceAttachmentSchema = {
  Key: AutoScalingInstanceAttachmentKey;
  CreateParams: AutoScalingInstanceAttachmentKey &
    AutoScalingInstanceAttachmentUpdateParams;
  UpdateParams: AutoScalingInstanceAttachmentUpdateParams;
  ReadResult: {};
};

const autoScalingInstanceAttachment =
  resource<AutoScalingInstanceAttachmentSchema>({
    type: "aws/auto-scaling/AutoScalingInstanceAttachment",
    provider: "@notation/aws/resources/auto-scaling",
    deletes: "the traffic that the group's load balancers send to the instance",
    requireCreateResult: true,
    untested: true,
    // A group that is deleted terminates its instances, and an instance that is
    // terminated leaves its group.
    blocksDeleteOf: [AutoScalingGroup.type, "aws/ec2/EC2Instance"],
  });

const fixedParam = () =>
  "An attachment belongs to one instance and one group. Declare another attachment with a new ID instead, and then remove this one.";

const autoScalingInstanceAttachmentSchema =
  autoScalingInstanceAttachment.defineSchema({
    AutoScalingGroupName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
      rejectReplace: fixedParam,
    },
    /** A running instance that is in no group yet. */
    InstanceId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.string(),
        v.regex(/^i-[0-9a-f]+$/, "Expected the ID of an instance"),
      ),
      rejectReplace: fixedParam,
    },
    /** With `false`, the group can terminate the instance when it gets smaller. */
    ProtectedFromScaleIn: {
      propertyType: "param",
      presence: "required",
      value: v.boolean(),
    },
  } as const);

/**
 * Untested. Replacement is disabled. An existing EC2 instance that joins an Auto
 * Scaling group. Create makes the group one instance larger, and delete makes it
 * one smaller. Delete leaves the instance running. Deploy refuses an instance
 * that is already in a group.
 *
 * Follows the blueprint `aws/auto-scaling/instance-attachment` at version 1.0.0.
 */
export const AutoScalingInstanceAttachment =
  autoScalingInstanceAttachmentSchema.defineOperations({
    create: async (params, context) => {
      if (!createdKey(context)) await attach(params);
      // The group decides the protection of an instance that joins it.
      await finishLongCreate(KIND, nameOf(params), context, async (created) => {
        const live = await find(params);
        if (!live && Number(created.tries) > STALE_READS) {
          throw new Error(
            `The instance ${params.InstanceId} left the group. See the activity history of the group for the reason.`,
          );
        }
        if (!live || isJoining(live)) {
          throw waiting(
            `${params.InstanceId} to join ${params.AutoScalingGroupName}`,
            created,
          );
        }
        if (isLeaving(live)) {
          throw new Error(
            `The group is terminating the instance ${params.InstanceId}, which has the state ${live.LifecycleState}. See the activity history of the group for the reason.`,
          );
        }
        if (isProtected(live) !== params.ProtectedFromScaleIn) {
          await protect(params, params.ProtectedFromScaleIn);
        }
      });
    },

    read: async (key, context) => {
      checkCreated(KIND, nameOf(key));
      const live = await find(key);
      if (!live) {
        throw new ResourceNotFoundError("The instance isn't in the group");
      }
      if (isLeaving(live)) {
        throw waiting(
          `${key.InstanceId}, which is ${live.LifecycleState}`,
          context,
        );
      }
      return { ...key, ProtectedFromScaleIn: isProtected(live) };
    },

    update: async (key, _patch, params) => {
      const live = await find(key);
      if (live?.LifecycleState?.startsWith("Warmed:")) {
        throw new Error(
          `AWS can't change the protection of ${key.InstanceId} while it is in the warm pool. Deploy again once the instance is in service.`,
        );
      }
      await protect(key, params.ProtectedFromScaleIn);
    },

    delete: (key, _state, context) =>
      keepContext(context, async () => {
        const live = await find(key);
        if (!live) return;
        const state: string = live.LifecycleState ?? "";
        const retained = state.endsWith(":Retained");
        const ready = retained || state === "InService";
        if (!context?.detached) {
          if (!retained) refuseDetach(key, state);
          if (ready) await detach(key, retained);
        }
        throw waiting(
          `${key.InstanceId} to leave ${key.AutoScalingGroupName}`,
          context,
          { detached: Boolean(context?.detached) || ready },
        );
      }),
  });

export type AutoScalingInstanceAttachmentInstance = InstanceType<
  typeof AutoScalingInstanceAttachment
>;

type Key = AutoScalingInstanceAttachmentKey;
type Live = NonNullable<Awaited<ReturnType<typeof find>>>;

/** How often a new instance can be missing from the group. */
const STALE_READS = 4;

const GONE = ["Terminated", "Detached", "Warmed:Terminated"];

const nameOf = (key: Key) => `${key.AutoScalingGroupName}/${key.InstanceId}`;

const isProtected = (live: Live) => live.ProtectedFromScaleIn ?? false;

const isJoining = ({ LifecycleState }: Live) =>
  Boolean(LifecycleState?.startsWith("Pending"));

const isLeaving = ({ LifecycleState }: Live) =>
  /^(Warmed:)?(Terminating|Detaching)/.test(LifecycleState ?? "") &&
  !LifecycleState?.endsWith(":Retained");

/** Returns what Auto Scaling knows of an instance, in whichever group it is. */
async function describe(InstanceId: string) {
  const { AutoScalingInstances } = await change(() =>
    autoScalingClient().describeAutoScalingInstances({
      InstanceIds: [InstanceId],
    }),
  );
  const live = AutoScalingInstances?.find(
    (entry) => entry.InstanceId === InstanceId,
  );
  return live && GONE.includes(live.LifecycleState ?? "") ? undefined : live;
}

/** Returns the instance if it is in the group of the key. */
async function find(key: Key) {
  const live = await describe(key.InstanceId);
  return live?.AutoScalingGroupName === key.AutoScalingGroupName
    ? live
    : undefined;
}

async function attach({
  AutoScalingGroupName,
  InstanceId,
}: Key): Promise<void> {
  const live = await describe(InstanceId);
  if (live) {
    throw new Error(
      `The instance ${InstanceId} is already in the Auto Scaling group ${live.AutoScalingGroupName}, and Notation can't confirm that this deployment attached it. If an earlier deploy was interrupted, it may have done so. Detach the instance in EC2, and deploy again.`,
    );
  }
  try {
    await autoScalingClient().attachInstances({
      AutoScalingGroupName,
      InstanceIds: [InstanceId],
    });
  } catch (error) {
    throw mapToStandardCreateError(error);
  }
}

const protect = (
  { AutoScalingGroupName, InstanceId }: Key,
  ProtectedFromScaleIn: boolean,
) =>
  change(() =>
    autoScalingClient().setInstanceProtection({
      AutoScalingGroupName,
      InstanceIds: [InstanceId],
      ProtectedFromScaleIn,
    }),
  );

function refuseDetach({ InstanceId }: Key, state: string): void {
  if (state === "Standby") {
    throw new ResourceDeletionRefusedError(
      `The instance ${InstanceId} is on standby. To detach it now could terminate another instance of the group. Put it back in service first.`,
    );
  }
  if (state.startsWith("Warmed:") && !state.startsWith("Warmed:Terminating")) {
    throw new ResourceDeletionRefusedError(
      `The instance ${InstanceId} is in the warm pool, and AWS can't detach it from there. Try again once it is in service.`,
    );
  }
}

/**
 * Makes the group one instance smaller, because the create made it one larger.
 * Otherwise AWS would start another instance. AWS doesn't allow that for an
 * instance that it retained after its termination.
 */
async function detach(key: Key, retained: boolean): Promise<void> {
  try {
    await autoScalingClient().detachInstances({
      AutoScalingGroupName: key.AutoScalingGroupName,
      InstanceIds: [key.InstanceId],
      ShouldDecrementDesiredCapacity: !retained,
    });
  } catch (error) {
    const known = matchError(error);
    if (!known && errorMetadata(error)?.status === 400) {
      throw new ResourceDeletionRefusedError(
        `AWS refused to detach ${key.InstanceId}: ${(error as Error).message} If the group has no more than its MinSize of instances, lower MinSize first.`,
        { cause: error },
      );
    }
    throw mapToStandardError(error, { known });
  }
}
