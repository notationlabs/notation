// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import {
  values,
  type RequestPaymentConfigurationPayer,
} from "@notation/blueprints-aws-s3/request-payment";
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

type Payer = RequestPaymentConfigurationPayer;

export type BucketRequestPaymentSchema = AwsSchema<{
  Key: { Bucket: string };
  CreateParams: { Bucket: string; Payer: Payer };
  UpdateParams: { Payer: Payer };
  ReadResult: { Bucket: string; Payer: Payer };
}>;

const bucketRequestPayment = resource<BucketRequestPaymentSchema>({
  type: "aws/s3/BucketRequestPayment",
  provider: "@notation/aws/resources",
  deletes: false,
  // A put replaces the setting, whoever made it.
  requireCreateResult: true,
  // S3 deletes the setting with the bucket.
  blocksDeleteOf: [Bucket.type],
});

const put = (Payer: Payer) => (target: { Bucket: string }) =>
  s3Client().putBucketRequestPayment({
    ...target,
    RequestPaymentConfiguration: { Payer },
  });

/**
 * Who pays for the requests and downloads of a bucket. Create fails if the
 * requester already pays, and deploy doesn't take the setting over. If someone
 * else changes it between the read and the create, deploy overwrites it. Delete
 * lets the owner of the bucket pay again.
 *
 * Follows the blueprint `aws/s3/request-payment` at version 1.3.0.
 */
export const BucketRequestPayment = bucketRequestPayment
  .defineSchema({
    Bucket: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.string(),
    },
    /**
     * `Requester` charges whoever makes a request, and refuses anonymous ones.
     * The owner of the bucket always pays for storage.
     */
    Payer: {
      propertyType: "param",
      presence: "required",
      value: v.picklist(values.Payer),
    },
  } as const)
  .defineOperations({
    create: ({ Bucket, Payer }, context) =>
      createSetting({
        Bucket,
        context,
        isTaken: async (target) =>
          (await s3Client().getBucketRequestPayment(target)).Payer ===
          "Requester",
        takenMessage: settingTaken(
          Bucket,
          "Requester Pays",
          "turn Requester Pays off",
        ),
        write: put(Payer),
      }),

    read: async ({ Bucket }) => {
      const { Payer } = await readSetting(
        "BucketRequestPayment",
        Bucket,
        (target) => s3Client().getBucketRequestPayment(target),
      );
      return { Bucket, Payer };
    },

    update: ({ Bucket }, _patch, { Payer }, _state, context) =>
      updateSetting({ Bucket, context, write: put(Payer) }),

    // S3 can't remove the setting. This is the one of a new bucket.
    delete: ({ Bucket }) => resetSetting(Bucket, put("BucketOwner")),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this BucketRequestPayment would change who pays for the requests to the bucket. For another bucket, declare another one with its own ID."
        : undefined,
  });

export type BucketRequestPaymentInstance = InstanceType<
  typeof BucketRequestPayment
>;
