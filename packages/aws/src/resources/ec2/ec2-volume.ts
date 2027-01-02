// Checking level: untested
import * as v from "valibot";
import { errorMetadata } from "@notation/blueprints-core";
import {
  resource,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import type { ModifyVolumeInput } from "@notation/blueprints-aws-ec2";
import { ec2Client } from "src/resources/ec2/client";
import {
  configureNew,
  createdId,
  createOnce,
  readOne,
  remove,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { mapToStandardError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  tagSpecifications,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";

const values = (
  await optionalPackage(
    "ec2",
    () => import("@notation/blueprints-aws-ec2/volume"),
  )
).values;

export type EC2VolumeUpdateParams = {
  Size?: number;
  VolumeType?: (typeof values)["VolumeType"][number];
  Iops?: number;
  Throughput?: number;
  MultiAttachEnabled?: boolean;
  TrimOnAttach?: (typeof values)["TrimOnAttach"][number];
  AutoEnableIO?: boolean;
  Tags?: Tags;
};

export type EC2VolumeSchema = {
  Key: { VolumeId: string };
  CreateParams: EC2VolumeUpdateParams & {
    AvailabilityZone?: string;
    AvailabilityZoneId?: string;
    Encrypted?: boolean;
    KmsKeyId?: string;
    SnapshotId?: string;
    OutpostArn?: string;
    VolumeInitializationRate?: number;
  };
  UpdateParams: EC2VolumeUpdateParams;
  ReadResult: {};
};

const ec2Volume = resource<EC2VolumeSchema>({
  type: "aws/ec2/EC2Volume",
  provider: "@notation/aws/resources/ec2",
  deletes: "data",
  readLagsCreate: true,
  untested: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;
const fixed = { ...optional, immutable: true } as const;
const count = v.pipe(v.number(), v.integer(), v.minValue(1));

const ec2VolumeSchema = ec2Volume.defineSchema({
  VolumeId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The zone, such as `eu-west-2a`. Either this or its ID. */
  AvailabilityZone: { ...fixed, value: v.string() },
  AvailabilityZoneId: { ...fixed, value: v.string() },
  /** The account's setting if it is left out. */
  Encrypted: { ...fixed, value: v.boolean() },
  KmsKeyId: { ...fixed, value: v.string() },
  /** The snapshot to copy the data from. */
  SnapshotId: { ...fixed, value: v.string() },
  OutpostArn: { ...fixed, value: v.string() },
  /** The speed in MiB/s at which EC2 copies the snapshot. */
  VolumeInitializationRate: { ...fixed, value: count },
  /**
   * The size in GiB, which can only grow. Extend the file system yourself
   * afterwards. The size of the snapshot if it is left out.
   */
  Size: { ...optional, value: count },
  VolumeType: { ...optional, value: v.picklist(values.VolumeType) },
  Iops: { ...optional, value: count },
  /** In MiB/s. */
  Throughput: { ...optional, value: count },
  /** Whether several instances can attach the volume. */
  MultiAttachEnabled: { ...optional, value: v.boolean(), default: false },
  TrimOnAttach: { ...optional, value: v.picklist(values.TrimOnAttach) },
  /** Whether I/O goes on after EC2 finds that the data may be inconsistent. */
  AutoEnableIO: { ...optional, value: v.boolean(), default: false },
  Tags: { ...optional, value: tagsValue, default: {} },
} as const);

/**
 * An EBS volume. Deploy grows it and changes its performance in place, and
 * refuses to make it smaller. It doesn't attach the volume to an instance.
 *
 * Follows the blueprint `aws/ec2/volume` at version 1.0.0.
 */
export const EC2Volume = ec2VolumeSchema.defineOperations({
  create: async (params, context) => {
    const ec2 = ec2Client();
    let VolumeId = createdId(context);
    if (!VolumeId) {
      const { AutoEnableIO, Tags, ...settings } = params;
      const created = await createOnce(context, (ClientToken) =>
        ec2.createVolume({
          ...settings,
          ClientToken,
          TagSpecifications: tagSpecifications(Tags, "volume"),
        }),
      );
      VolumeId = created.VolumeId;
    }
    const id = VolumeId;
    if (params.AutoEnableIO) {
      await configureNew(id, context, {
        configure: () => setAutoEnableIO(id, true),
        delete: () => ec2.deleteVolume({ VolumeId: id }),
      });
    }
    return { VolumeId: id };
  },

  // The fixed fields are left out. A difference in one of them would replace
  // the volume and its data.
  read: async (key, context, params) => {
    const volume = await describe(key.VolumeId);
    if (volume.State === "deleted") {
      throw new ResourceNotFoundError("The volume was deleted");
    }
    checkState(
      key.VolumeId,
      volume.State,
      { changing: ["creating", "deleting"], failed: ["error"] },
      context,
    );
    return {
      ...key,
      ...settingsOf(volume),
      ...(params?.AutoEnableIO !== undefined && {
        AutoEnableIO: await readAutoEnableIO(key.VolumeId),
      }),
      Tags: tagsOfList(volume.Tags, "Key", "Value"),
    };
  },

  update: (key, patch, params, _state, context) =>
    keepContext(context, async () => {
      if (MODIFIABLE.some((name) => name in patch)) {
        await modify(key.VolumeId, params, context);
      }
      if ("AutoEnableIO" in patch) {
        try {
          await setAutoEnableIO(key.VolumeId, params.AutoEnableIO ?? false);
        } catch (error) {
          throw mapToStandardError(error);
        }
      }
      if ("Tags" in patch) {
        const { Tags } = await describe(key.VolumeId);
        const current = tagsOfList(Tags, "Key", "Value");
        await setTags(key.VolumeId, current, params.Tags ?? {});
      }
    }),

  delete: async (key) => {
    try {
      await remove(() => ec2Client().deleteVolume(key));
    } catch (error) {
      if (codeOf(error) !== "VolumeInUse") throw error;
      throw new Error(
        `The volume ${key.VolumeId} is still attached to an instance. Detach it before you delete it.`,
        { cause: error },
      );
    }
  },

  rejectChange: (previous, desired, { replace }) => {
    if (replace || !desired) return undefined;
    const [from, to] = [previous.Size, desired.Size];
    return typeof from === "number" && typeof to === "number" && to < from
      ? smaller(from)
      : undefined;
  },

  deriveParams: ({ config }) => {
    if (
      (config.AvailabilityZone === undefined) ===
      (config.AvailabilityZoneId === undefined)
    ) {
      throw new Error("Set either AvailabilityZone or AvailabilityZoneId.");
    }
    return {};
  },
});

export type EC2VolumeInstance = InstanceType<typeof EC2Volume>;

const MODIFIABLE = [
  "Size",
  "VolumeType",
  "Iops",
  "Throughput",
  "MultiAttachEnabled",
  "TrimOnAttach",
] as const satisfies (keyof EC2VolumeUpdateParams & keyof ModifyVolumeInput)[];

const codeOf = (error: unknown) =>
  (errorMetadata(error) as { code?: string } | undefined)?.code;

const smaller = (size: number) =>
  `EC2 can't make a volume smaller, and this one has ${size} GiB. Set Size to at least ${size}. To use a smaller volume, declare one with another ID and copy the data to it.`;

const describe = (VolumeId: string) =>
  readOne("The volume", async () => {
    const { Volumes } = await ec2Client().describeVolumes({
      VolumeIds: [VolumeId],
    });
    return Volumes;
  });

const settingsOf = (volume: Awaited<ReturnType<typeof describe>>) => ({
  Size: volume.Size,
  VolumeType: volume.VolumeType,
  Iops: volume.Iops,
  Throughput: volume.Throughput,
  MultiAttachEnabled: volume.MultiAttachEnabled ?? false,
  TrimOnAttach: volume.TrimOnAttach,
});

async function readAutoEnableIO(VolumeId: string): Promise<boolean> {
  try {
    const { AutoEnableIO } = await ec2Client().describeVolumeAttribute({
      VolumeId,
      Attribute: "autoEnableIO",
    });
    return AutoEnableIO?.Value ?? false;
  } catch (error) {
    throw mapToStandardError(error);
  }
}

const setAutoEnableIO = (VolumeId: string, Value: boolean) =>
  ec2Client().modifyVolumeAttribute({ VolumeId, AutoEnableIO: { Value } });

/**
 * Changes the size and the performance, and waits until EC2 has done so. EC2
 * can use the new size while it still optimizes the volume, which can take
 * hours, so deploy doesn't wait for that.
 */
async function modify(
  VolumeId: string,
  params: EC2VolumeUpdateParams,
  context: ResourceOperationContext | undefined,
): Promise<void> {
  const ec2 = ec2Client();
  const live = settingsOf(await describe(VolumeId));
  if (params.Size !== undefined && params.Size < (live.Size ?? 0)) {
    throw new Error(smaller(live.Size!));
  }
  const last = await lastModification(VolumeId);
  if (last?.ModificationState === "modifying") {
    throw waiting(`EC2 to change ${VolumeId}`, context);
  }
  const wanted = {
    ...params,
    MultiAttachEnabled: params.MultiAttachEnabled ?? false,
  };
  const set = MODIFIABLE.filter((name) => wanted[name] !== undefined);
  const changed = set.filter((name) => wanted[name] !== live[name]);
  if (changed.length === 0) return;
  if (context?.modified) {
    if (last?.ModificationState === "failed") {
      throw new Error(
        `EC2 couldn't change the volume ${VolumeId}: ${last.StatusMessage ?? "no reason given"}`,
      );
    }
    throw waiting(`EC2 to change ${VolumeId}`, context);
  }
  if (last?.ModificationState === "optimizing") {
    throw new Error(
      `EC2 still optimizes the volume ${VolumeId} after its last change, and refuses another one until it is done. That can take hours. Deploy again when its modification state is completed.`,
    );
  }
  // Another type can need the performance settings, even unchanged ones.
  const sent = changed.includes("VolumeType")
    ? set.filter(
        (name) =>
          changed.includes(name) || name === "Iops" || name === "Throughput",
      )
    : changed;
  try {
    await ec2.modifyVolume({
      VolumeId,
      ...Object.fromEntries(sent.map((name) => [name, wanted[name]])),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
  throw waiting(`EC2 to change ${VolumeId}`, context, { modified: true });
}

async function lastModification(VolumeId: string) {
  try {
    // With a filter, a volume that was never changed gives an empty list.
    const { VolumesModifications } =
      await ec2Client().describeVolumesModifications({
        Filters: [{ Name: "volume-id", Values: [VolumeId] }],
      });
    return VolumesModifications?.[0];
  } catch (error) {
    throw mapToStandardError(error);
  }
}
