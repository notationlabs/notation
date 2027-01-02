// Checking level: untested
import * as v from "valibot";
import { errorMetadata } from "@notation/blueprints-core";
import {
  resource,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { deleteAndWait, readFirst } from "src/resources/ec2/changes";
import { ec2Client } from "src/resources/ec2/client";
import { EC2Instance } from "src/resources/ec2/ec2-instance";
import { EC2Volume } from "src/resources/ec2/ec2-volume";
import { createError, readOne } from "src/resources/ec2/shared";
import { checkState, waiting } from "src/resources/utils/wait";

export type EC2VolumeAttachmentKey = {
  VolumeId: string;
  InstanceId: string;
  Device: string;
};

export type EC2VolumeAttachmentSchema = {
  Key: EC2VolumeAttachmentKey;
  CreateParams: EC2VolumeAttachmentKey & { EbsCardIndex?: number };
  UpdateParams: {};
  ReadResult: { DeleteOnTermination?: boolean };
};

const ec2VolumeAttachment = resource<EC2VolumeAttachmentSchema>({
  type: "aws/ec2/EC2VolumeAttachment",
  provider: "@notation/aws/resources/ec2",
  deletes: "data that the instance hasn't written to the volume yet",
  // EC2 refuses to delete an attached volume, and terminating the instance
  // detaches it.
  blocksDeleteOf: [EC2Volume.type, EC2Instance.type],
  requireCreateResult: true,
  readLagsCreate: true,
  untested: true,
});

const key = {
  propertyType: "param",
  presence: "required",
  primaryKey: true,
  immutable: true,
  value: v.pipe(v.string(), v.minLength(1)),
} as const;

const ec2VolumeAttachmentSchema = ec2VolumeAttachment.defineSchema({
  VolumeId: key,
  /** An instance in the Availability Zone of the volume. */
  InstanceId: key,
  /** The name of the device on the instance, such as `/dev/sdh`. */
  Device: key,
  EbsCardIndex: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.number(), v.integer(), v.minValue(0)),
  },
  /** Whether EC2 deletes the volume and its data with the instance. */
  DeleteOnTermination: {
    propertyType: "computed",
    presence: "optional",
    value: v.boolean(),
  },
} as const);

/**
 * The attachment of an EBS volume to an instance. Deploy never takes over an
 * existing attachment, and never forces a volume off an instance.
 *
 * Follows the blueprint `aws/ec2/volume-attachment` at version 1.0.0.
 */
export const EC2VolumeAttachment = ec2VolumeAttachmentSchema.defineOperations({
  create: async (params, context) => {
    const volume = await readFirst(context, () => describe(params.VolumeId));
    if (volume.State === "creating") {
      throw waiting(`${params.VolumeId}, which is creating`, context);
    }
    const existing = volume.Attachments?.find(
      ({ InstanceId, State }) =>
        InstanceId === params.InstanceId && State !== "detached",
    );
    if (existing) {
      throw new Error(
        `The volume ${params.VolumeId} is already attached to ${params.InstanceId} as ${existing.Device}. Notation doesn't take over an existing attachment, so detach the volume first.`,
      );
    }
    try {
      await ec2Client().attachVolume(params);
    } catch (error) {
      throw createError(error, context);
    }
  },

  read: async (key, context) => {
    const attachment = await readAttachment(key, context);
    return { ...key, DeleteOnTermination: attachment.DeleteOnTermination };
  },

  delete: (key, _state, context) =>
    deleteAndWait(`the attachment of ${key.VolumeId}`, context, {
      send: async () => {
        try {
          // Without `Force`, which could damage the file system.
          await ec2Client().detachVolume({
            VolumeId: key.VolumeId,
            InstanceId: key.InstanceId,
            Device: key.Device,
          });
        } catch (error) {
          const code = (errorMetadata(error) as { code?: string } | undefined)
            ?.code;
          // An earlier attempt whose reply got lost, or someone else.
          if (code !== "IncorrectState") throw error;
          const { State } = await findAttachment(key);
          if (State !== "detaching" && State !== "busy") throw error;
        }
      },
      read: async (at) => {
        const { State } = await findAttachment(key);
        if (State === "busy" && Number(at?.waits ?? 0) >= 5) {
          throw new Error(
            `The instance ${key.InstanceId} still uses the volume ${key.VolumeId}. Unmount it on the instance, and deploy again.`,
          );
        }
      },
    }),
});

export type EC2VolumeAttachmentInstance = InstanceType<
  typeof EC2VolumeAttachment
>;

const describe = (VolumeId: string) =>
  readOne("The volume", async () => {
    const { Volumes } = await ec2Client().describeVolumes({
      VolumeIds: [VolumeId],
    });
    return Volumes;
  });

async function findAttachment(key: EC2VolumeAttachmentKey) {
  const { Attachments } = await describe(key.VolumeId);
  const attachment = Attachments?.find(
    ({ InstanceId, Device, State }) =>
      InstanceId === key.InstanceId &&
      Device === key.Device &&
      State !== "detached",
  );
  if (!attachment) {
    throw new ResourceNotFoundError("The attachment was not found");
  }
  return attachment;
}

async function readAttachment(
  key: EC2VolumeAttachmentKey,
  context: ResourceOperationContext | undefined,
) {
  const attachment = await findAttachment(key);
  checkState(
    `the attachment of ${key.VolumeId}`,
    attachment.State,
    { changing: ["attaching", "detaching"], failed: [] },
    context,
  );
  return attachment;
}
