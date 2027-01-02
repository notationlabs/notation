// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError, sameValue } from "@notation/resource";
import type { GetBucketLoggingOutput } from "@notation/blueprints-aws-s3";
import { values } from "@notation/blueprints-aws-s3/logging";
import { s3Client } from "src/resources/utils/aws-clients";
import { canonical } from "src/resources/utils/live-form";
import type { AwsSchema } from "src/resources/utils/types";
import { Bucket } from "./bucket";
import {
  createSetting,
  readSetting,
  resetSetting,
  settingTaken,
  updateSetting,
} from "./bucket-setting";

const text = v.pipe(v.string(), v.minLength(1));

const loggingValue = v.strictObject({
  /**
   * The bucket that gets the logs, in the same account and Region. S3 doesn't
   * check that it can write there.
   */
  TargetBucket: text,
  /** What the key of each log object starts with. It can be empty. */
  TargetPrefix: v.string(),
  /** Who can use the log objects. Only for a target that has ACLs on. */
  TargetGrants: v.optional(
    v.pipe(
      v.array(
        v.strictObject({
          // S3 refuses an email address in several Regions.
          Grantee: v.variant("Type", [
            v.strictObject({ Type: v.literal("CanonicalUser"), ID: text }),
            v.strictObject({ Type: v.literal("Group"), URI: text }),
          ]),
          Permission: v.picklist(
            values["LoggingEnabled.TargetGrants[].Permission"],
          ),
        }),
      ),
      v.minLength(1, "Expected a grant. Leave out TargetGrants for none"),
    ),
  ),
  /** The layout of the keys. Without it, S3 uses `SimplePrefix`. */
  TargetObjectKeyFormat: v.optional(
    v.union([
      v.strictObject({ SimplePrefix: v.strictObject({}) }),
      v.strictObject({
        PartitionedPrefix: v.strictObject({
          /** The date of the partitions. S3 uses `EventTime` without it. */
          PartitionDateSource: v.optional(
            v.picklist(
              values[
                "LoggingEnabled.TargetObjectKeyFormat.PartitionedPrefix.PartitionDateSource"
              ],
            ),
          ),
        }),
      }),
    ]),
  ),
});

export type BucketLoggingEnabled = v.InferOutput<typeof loggingValue>;

export type BucketLoggingSchema = AwsSchema<{
  Key: { Bucket: string };
  CreateParams: { Bucket: string; LoggingEnabled: BucketLoggingEnabled };
  UpdateParams: { LoggingEnabled: BucketLoggingEnabled };
  ReadResult: { Bucket: string; LoggingEnabled: BucketLoggingEnabled };
}>;

const bucketLogging = resource<BucketLoggingSchema>({
  type: "aws/s3/BucketLogging",
  provider: "@notation/aws/resources",
  deletes: false,
  // A put replaces the setting, whoever made it.
  requireCreateResult: true,
  // S3 deletes the setting with the bucket.
  blocksDeleteOf: [Bucket.type],
});

const put =
  (LoggingEnabled?: BucketLoggingEnabled) => (target: { Bucket: string }) =>
    s3Client().putBucketLogging({
      ...target,
      BucketLoggingStatus: { LoggingEnabled },
    });

/**
 * Where S3 writes the access logs of a bucket. Create fails if the bucket
 * already has logging, and deploy doesn't take it over. If someone else turns
 * logging on between the read and the create, deploy overwrites it. Delete
 * turns logging off, and keeps the logs.
 *
 * Follows the blueprint `aws/s3/logging` at version 1.3.0.
 */
export const BucketLogging = bucketLogging
  .defineSchema({
    /** The bucket whose requests S3 logs. */
    Bucket: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.string(),
    },
    LoggingEnabled: {
      propertyType: "param",
      presence: "required",
      value: loggingValue,
    },
  } as const)
  .defineOperations({
    create: ({ Bucket, LoggingEnabled }, context) =>
      createSetting({
        Bucket,
        context,
        isTaken: async (target) =>
          Boolean((await s3Client().getBucketLogging(target)).LoggingEnabled),
        takenMessage: settingTaken(
          Bucket,
          "access logging",
          "turn logging off",
        ),
        write: put(LoggingEnabled),
      }),

    read: async ({ Bucket }, _context, params) => {
      const { LoggingEnabled: live } = await readSetting(
        "BucketLogging",
        Bucket,
        (target) => s3Client().getBucketLogging(target),
      );
      if (!live) throw new ResourceNotFoundError("BucketLogging was not found");
      const sent = params?.LoggingEnabled;
      return {
        Bucket,
        LoggingEnabled:
          sent && sameValue(comparable(live), comparable(sent))
            ? sent
            : ({
                ...live,
                TargetGrants: live.TargetGrants?.length
                  ? live.TargetGrants
                  : undefined,
              } as BucketLoggingEnabled),
      };
    },

    update: ({ Bucket }, _patch, { LoggingEnabled }, _state, context) =>
      updateSetting({ Bucket, context, write: put(LoggingEnabled) }),

    delete: ({ Bucket }) => resetSetting(Bucket, put()),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this BucketLogging would stop the access logs of the bucket, and S3 doesn't write the missed lines later. For another bucket, declare another one with its own ID."
        : undefined,
  });

export type BucketLoggingInstance = InstanceType<typeof BucketLogging>;

const ORDERED = new Set<string>();

/** The setting with its defaults, and with the grants in a fixed order. */
function comparable(
  logging:
    | BucketLoggingEnabled
    | NonNullable<GetBucketLoggingOutput["LoggingEnabled"]>,
) {
  const { TargetBucket, TargetPrefix, TargetGrants = [] } = logging;
  const { PartitionedPrefix } = {
    PartitionedPrefix: undefined,
    ...logging.TargetObjectKeyFormat,
  };
  return canonical(
    {
      TargetBucket,
      TargetPrefix,
      TargetGrants,
      PartitionDateSource:
        PartitionedPrefix &&
        (PartitionedPrefix.PartitionDateSource ?? "EventTime"),
    },
    ORDERED,
  );
}
