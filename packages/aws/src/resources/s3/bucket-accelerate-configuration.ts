// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import {
  values,
  type AccelerateConfigurationStatus,
} from "@notation/blueprints-aws-s3/accelerate-configuration";
import { s3Client } from "src/resources/utils/aws-clients";
import type { AwsSchema } from "src/resources/utils/types";
import { Bucket } from "./bucket";
import {
  createSetting,
  readSetting,
  resetSetting,
  settingTaken,
  updateSetting,
} from "./bucket-setting";

type Status = AccelerateConfigurationStatus;

export type BucketAccelerateConfigurationSchema = AwsSchema<{
  Key: { Bucket: string };
  CreateParams: { Bucket: string; Status: Status };
  UpdateParams: { Status: Status };
  ReadResult: { Bucket: string; Status: Status };
}>;

const bucketAccelerateConfiguration =
  resource<BucketAccelerateConfigurationSchema>({
    type: "aws/s3/BucketAccelerateConfiguration",
    provider: "@notation/aws/resources",
    deletes: false,
    untested: true,
    // A put replaces the setting, whoever made it.
    requireCreateResult: true,
    // S3 deletes the setting with the bucket.
    blocksDeleteOf: [Bucket.type],
  });

// A bucket that never had acceleration has no status. As with Suspended, its
// accelerate endpoint refuses requests.
const readStatus = async (target: { Bucket: string }): Promise<Status> =>
  (await s3Client().getBucketAccelerateConfiguration(target)).Status ??
  "Suspended";

const put = (Status: Status) => (target: { Bucket: string }) =>
  s3Client().putBucketAccelerateConfiguration({
    ...target,
    AccelerateConfiguration: { Status },
  });

/**
 * Untested. Replacement is disabled. Whether a bucket accepts faster transfers
 * through its accelerate endpoint, which can cost more. Create fails if
 * acceleration is already on, and deploy doesn't take the setting over. If
 * someone else turns it on between the read and the create, deploy overwrites
 * it. Delete turns acceleration off.
 *
 * Follows the blueprint `aws/s3/accelerate-configuration` at version 1.3.0.
 */
export const BucketAccelerateConfiguration = bucketAccelerateConfiguration
  .defineSchema({
    Bucket: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.string(),
        v.excludes(
          ".",
          "S3 doesn't accelerate a bucket whose name has a period",
        ),
      ),
    },
    Status: {
      propertyType: "param",
      presence: "required",
      value: v.picklist(values.Status),
    },
  } as const)
  .defineOperations({
    create: ({ Bucket, Status }, context) =>
      createSetting({
        Bucket,
        context,
        isTaken: async (target) => (await readStatus(target)) === "Enabled",
        takenMessage: settingTaken(
          Bucket,
          "transfer acceleration",
          "suspend the acceleration",
        ),
        write: put(Status),
      }),

    read: async ({ Bucket }) => ({
      Bucket,
      Status: await readSetting(
        "BucketAccelerateConfiguration",
        Bucket,
        readStatus,
      ),
    }),

    update: ({ Bucket }, _patch, { Status }, _state, context) =>
      updateSetting({ Bucket, context, write: put(Status) }),

    // S3 can't remove the status, and some Regions refuse the put.
    delete: ({ Bucket }) =>
      resetSetting(Bucket, async (target) => {
        if ((await readStatus(target)) === "Enabled") {
          await put("Suspended")(target);
        }
      }),
  });

export type BucketAccelerateConfigurationInstance = InstanceType<
  typeof BucketAccelerateConfiguration
>;
