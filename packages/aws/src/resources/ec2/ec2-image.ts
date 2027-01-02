// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError, sameValue } from "@notation/resource";
import { ec2Client } from "src/resources/ec2/client";
import {
  createSent,
  isFound,
  readOne,
  readOrMissing,
  remove,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { mapToStandardError } from "src/resources/utils/errors";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import {
  tagSpecifications,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";

const values = (
  await optionalPackage(
    "ec2",
    () => import("@notation/blueprints-aws-ec2/image"),
  )
).values;

/** Who can start instances from an image. */
export type EC2ImageLaunchPermission =
  | { UserId: string }
  | { OrganizationArn: string }
  | { OrganizationalUnitArn: string }
  | { Group: "all" };

export type EC2ImageUpdateParams = {
  Description?: string;
  NoReboot?: boolean;
  DeprecationTime?: string;
  LaunchPermissions?: EC2ImageLaunchPermission[];
  Tags?: Tags;
};

export type EC2ImageCreateParams = EC2ImageUpdateParams & {
  InstanceId: string;
  Name: string;
  SnapshotLocation?: (typeof values)["SnapshotLocation"][number];
  BootModeOverride?: (typeof values)["BootModeOverride"][number];
  BlockDeviceMappings?: v.InferOutput<typeof blockDeviceMappings>;
};

export type EC2ImageSchema = {
  Key: { ImageId: string };
  CreateParams: EC2ImageCreateParams;
  UpdateParams: EC2ImageUpdateParams;
  ReadResult: { State?: string; SnapshotIds?: string[] };
};

const ec2Image = resource<EC2ImageSchema>({
  type: "aws/ec2/EC2Image",
  provider: "@notation/aws/resources/ec2",
  deletes: "machine image",
  readLagsCreate: true,
  untested: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;
const fixed = { ...optional, immutable: true } as const;
const count = v.pipe(v.number(), v.integer(), v.minValue(1));

const blockDeviceMappings = v.array(
  v.strictObject({
    DeviceName: v.string(),
    /** An empty text leaves the device out of the image. */
    NoDevice: v.optional(v.string()),
    VirtualName: v.optional(v.string()),
    Ebs: v.optional(
      v.strictObject({
        DeleteOnTermination: v.optional(v.boolean()),
        SnapshotId: v.optional(v.string()),
        VolumeSize: v.optional(count),
        VolumeType: v.optional(
          v.picklist(values["BlockDeviceMappings[].Ebs.VolumeType"]),
        ),
        Iops: v.optional(count),
        Throughput: v.optional(count),
      }),
    ),
  }),
);

const text = v.pipe(v.string(), v.minLength(1));

const launchPermission = v.union([
  v.strictObject({
    UserId: v.pipe(v.string(), v.regex(/^\d{12}$/, "Expected an account ID")),
  }),
  v.strictObject({ OrganizationArn: text }),
  v.strictObject({ OrganizationalUnitArn: text }),
  v.strictObject({ Group: v.picklist(values["LaunchPermissions[].Group"]) }),
]);

const ec2ImageSchema = ec2Image.defineSchema({
  ImageId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The instance to copy the volumes of. It can be running or stopped. */
  InstanceId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** Unique among the images of the account in the region. */
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[A-Za-z0-9()[\] ./\-'@_]{3,128}$/,
        "Expected 3 to 128 letters, digits, spaces and characters of ()[]./-'@_",
      ),
    ),
  },
  Description: { ...optional, value: v.pipe(text, v.maxLength(255)) },
  /**
   * `false` lets EC2 reboot the instance first, so that the image has all data
   * that the instance has written. Without a reboot, data that is still in its
   * memory is missing. Only the create uses this.
   *
   * Default: `true`.
   */
  NoReboot: { ...optional, value: v.boolean() },
  /** Only for an instance in a Local Zone or on an Outpost. */
  SnapshotLocation: { ...fixed, value: v.picklist(values.SnapshotLocation) },
  BootModeOverride: { ...fixed, value: v.picklist(values.BootModeOverride) },
  BlockDeviceMappings: { ...fixed, value: blockDeviceMappings },
  /** In UTC and whole minutes, such as `2028-01-31T00:00:00Z`. */
  DeprecationTime: {
    ...optional,
    value: v.pipe(
      v.string(),
      v.check(
        (time) =>
          /^\d{4}-\d\d-\d\dT\d\d:\d\d:00Z$/.test(time) &&
          toTime(new Date(time)) === time,
        "Expected a time in UTC and whole minutes, such as 2028-01-31T00:00:00Z",
      ),
    ),
  },
  /**
   * Who else can start instances from the image, and read what is on its
   * volumes. If it is left out, deploy doesn't look at the permissions.
   */
  LaunchPermissions: { ...optional, value: v.array(launchPermission) },
  Tags: { ...optional, value: tagsValue, default: {} },
  /** `disabled` means that nobody can start an instance from the image. */
  State: { propertyType: "computed", presence: "optional", value: v.string() },
  /** The snapshots with the data, which stay when the image is deleted. */
  SnapshotIds: {
    propertyType: "computed",
    presence: "optional",
    value: v.array(v.string()),
  },
} as const);

/**
 * A machine image (AMI) that EC2 makes from an instance. Deploy doesn't reboot
 * the instance unless `NoReboot` is `false`. Delete keeps the snapshots of the
 * image. Deploy doesn't manage the protection against deregistration, because
 * AWS doesn't document how to read it.
 *
 * Follows the blueprint `aws/ec2/image` at version 2.2.0.
 */
export const EC2Image = ec2ImageSchema.defineOperations({
  create: (params, context) =>
    keepContext(context, async () => {
      const ImageId =
        createdKey(context) ?? (await createImage(params, context));
      if (!hasSettings(params)) return { ImageId };
      // EC2 can refuse to change an image that it is still making. After these
      // waits, the create has to end, so that deploy records the image.
      if (Number(context?.waits ?? 0) < 25 && (await isPending(ImageId))) {
        throw waiting(`EC2 to make the image ${ImageId}`, context, {
          created: ImageId,
        });
      }
      await finishCreate(NAME, ImageId, context, () =>
        configure(ImageId, params),
      );
      return { ImageId };
    }),

  // The fixed fields are left out. A difference in one of them would replace
  // the image.
  read: async (key, context, params) => {
    const image = await describe(key.ImageId);
    const reason = image.StateReason?.Message;
    if (["failed", "error", "invalid"].includes(image.State)) {
      throw new Error(
        `EC2 reports the state ${image.State} for the image ${key.ImageId}${reason ? `: ${reason}` : ""}. Correct the cause and deregister the image in EC2. The next deploy then makes it again.`,
      );
    }
    if (["pending", "transient"].includes(image.State)) {
      throw waiting(`${key.ImageId}, which is ${image.State}`, context);
    }
    checkCreated(NAME, key.ImageId);
    return {
      ...key,
      ...observedSettings<EC2ImageUpdateParams>(
        ["Description", "DeprecationTime"],
        {
          Description: image.Description,
          DeprecationTime:
            image.DeprecationTime && toTime(new Date(image.DeprecationTime)),
        },
        params,
      ),
      // EC2 removes the permissions of an image that someone disables, and
      // doesn't let anyone share it.
      ...(params?.LaunchPermissions &&
        image.State !== "disabled" &&
        observedSettings<EC2ImageUpdateParams>(
          ["LaunchPermissions"],
          { LaunchPermissions: await readPermissions(key.ImageId) },
          params,
        )),
      Tags: tagsOfList(image.Tags, "Key", "Value"),
      State: image.State,
      SnapshotIds: image.BlockDeviceMappings?.flatMap(
        ({ Ebs }) => Ebs?.SnapshotId ?? [],
      ),
    };
  },

  update: async (key, patch, params) => {
    const ec2 = ec2Client();
    try {
      if ("Description" in patch && params.Description) {
        await ec2.modifyImageAttribute({
          ...key,
          Description: { Value: params.Description },
        });
      }
      if ("DeprecationTime" in patch) {
        await setDeprecation(key.ImageId, params.DeprecationTime);
      }
    } catch (error) {
      throw mapToStandardError(error);
    }
    if ("LaunchPermissions" in patch && params.LaunchPermissions) {
      await setPermissions(key.ImageId, params.LaunchPermissions);
    }
    if ("Tags" in patch) {
      const { Tags } = await describe(key.ImageId);
      const current = tagsOfList(Tags, "Key", "Value");
      await setTags(key.ImageId, current, params.Tags ?? {});
    }
  },

  delete: async (key) => {
    // EC2 refuses to deregister an image again while it still returns it.
    if (!(await isFound(() => describe(key.ImageId)))) return;
    await remove(() => ec2Client().deregisterImage(key));
  },

  rejectChange: (previous, desired) => {
    if (!desired) return undefined;
    const { Description, LaunchPermissions } = previous;
    const removed = removedMember({ Description, LaunchPermissions }, desired);
    if (removed === "LaunchPermissions") {
      return "Without LaunchPermissions, the image would stay shared. Set it to [] to stop sharing the image.";
    }
    return (
      removed &&
      `AWS doesn't document how to remove the ${removed} of an image. Set the value that you want instead.`
    );
  },
});

export type EC2ImageInstance = InstanceType<typeof EC2Image>;

const NAME = "image";

/** Returns a time without its milliseconds, which EC2 adds. */
const toTime = (date: Date) =>
  Number.isNaN(date.getTime())
    ? undefined
    : date.toISOString().replace(/\.\d{3}Z$/, "Z");

const hasSettings = (params: EC2ImageUpdateParams) =>
  Boolean(params.DeprecationTime || params.LaunchPermissions?.length);

// Without these, EC2 hides an image that someone has disabled. Deploy would
// then take it for missing, and make another one.
const ALL = { IncludeDisabled: true, IncludeDeprecated: true };

type Context = Parameters<typeof waiting>[1];

async function createImage(
  params: EC2ImageCreateParams,
  context: Context,
): Promise<string> {
  const { InstanceId, Name } = params;
  const { Images } = await readOrMissing("The image", () =>
    ec2Client().describeImages({
      ...ALL,
      Owners: ["self"],
      Filters: [{ Name: "name", Values: [Name] }],
    }),
  );
  const existing = (
    Images as { ImageId: string; Name?: string; SourceInstanceId?: string }[]
  )?.find((image) => image.Name === Name);
  if (existing) {
    // An earlier attempt found the name free, and got no answer.
    if (context?.sent && existing.SourceInstanceId === InstanceId) {
      return existing.ImageId;
    }
    throw new Error(
      `The image ${existing.ImageId} already has the name ${Name}, and Notation can't confirm that this deployment made it. Choose another name, or deregister that image in EC2 if you don't need it.`,
    );
  }
  const { ImageId } = await createSent(context, () =>
    ec2Client().createImage({
      InstanceId,
      Name,
      Description: params.Description,
      // EC2 would reboot the instance if this was left out.
      NoReboot: params.NoReboot ?? true,
      SnapshotLocation: params.SnapshotLocation,
      BootModeOverride: params.BootModeOverride,
      BlockDeviceMappings: params.BlockDeviceMappings,
      TagSpecifications: tagSpecifications(params.Tags, "image"),
    }),
  );
  if (!ImageId) {
    throw new Error(
      `EC2 returned no ID for the image ${Name}. Check the images in EC2 before you deploy again.`,
    );
  }
  return ImageId;
}

/** Never fails, because deploy would then forget the new image. */
async function isPending(ImageId: string): Promise<boolean> {
  try {
    const { State } = await describe(ImageId);
    return State === "pending" || State === "transient";
  } catch {
    return true;
  }
}

/** Shares the image last, after everything else is in place. */
async function configure(
  ImageId: string,
  params: EC2ImageUpdateParams,
): Promise<void> {
  if (params.DeprecationTime) {
    await setDeprecation(ImageId, params.DeprecationTime);
  }
  if (params.LaunchPermissions?.length) {
    await setPermissions(ImageId, params.LaunchPermissions);
  }
}

const setDeprecation = (ImageId: string, time: string | undefined) =>
  time
    ? ec2Client().enableImageDeprecation({
        ImageId,
        DeprecateAt: new Date(time),
      })
    : ec2Client().disableImageDeprecation({ ImageId });

async function readPermissions(
  ImageId: string,
): Promise<EC2ImageLaunchPermission[]> {
  const { LaunchPermissions } = await readOrMissing("The image", () =>
    ec2Client().describeImageAttribute({
      ImageId,
      Attribute: "launchPermission",
    }),
  );
  return (LaunchPermissions ?? []) as EC2ImageLaunchPermission[];
}

/** Makes the permissions of the image equal to `wanted`. */
async function setPermissions(
  ImageId: string,
  wanted: EC2ImageLaunchPermission[],
): Promise<void> {
  const live = await readPermissions(ImageId);
  const without = (
    from: EC2ImageLaunchPermission[],
    other: EC2ImageLaunchPermission[],
  ) => from.filter((entry) => !other.some((one) => sameValue(one, entry)));
  const Add = without(wanted, live);
  const Remove = without(live, wanted);
  if (!Add.length && !Remove.length) return;
  try {
    await ec2Client().modifyImageAttribute({
      ImageId,
      LaunchPermission: {
        ...(Add.length && { Add }),
        ...(Remove.length && { Remove }),
      },
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}

async function describe(ImageId: string) {
  const image = await readOne("The image", async () => {
    const { Images } = await ec2Client().describeImages({
      ...ALL,
      ImageIds: [ImageId],
    });
    return Images;
  });
  // EC2 can return an image for a while after it was deregistered.
  if (image.State === "deregistered") {
    throw new ResourceNotFoundError("The image was deregistered");
  }
  // The type in the blueprint lacks the time.
  return image as typeof image & { DeprecationTime?: string };
}
