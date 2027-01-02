// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetObjectLockConfigurationOutput } from "@notation/blueprints-aws-s3";
import { values } from "@notation/blueprints-aws-s3/object-lock-configuration";
import { s3Client } from "src/resources/utils/aws-clients";
import type { AwsSchema } from "src/resources/utils/types";
import { s3Error, type BucketTarget } from "src/resources/s3-request";
import { Bucket } from "./bucket";
import {
  createSetting,
  readSetting,
  resetSetting,
  settingTaken,
  updateSetting,
  type PassingRefusal,
} from "./bucket-setting";

const whole = (most: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(most));

/** A time in days or in years. */
const period = {
  Days: v.optional(whole(36_500)),
  Years: v.optional(whole(100)),
};

const ruleValue = v.strictObject({
  DefaultRetention: v.pipe(
    v.strictObject({
      /**
       * With `COMPLIANCE`, nobody can delete an object version before its time
       * ends, and nobody can shorten that time. With `GOVERNANCE`, callers
       * with `s3:BypassGovernanceRetention` can.
       */
      Mode: v.picklist(values["Rule.DefaultRetention.Mode"]),
      ...period,
      /**
       * Holds each new object until someone releases it. Its retention of this
       * length starts then.
       */
      DefaultEventHold: v.optional(
        v.pipe(
          v.strictObject(period),
          v.check(
            ({ Days, Years }) => (Days === undefined) !== (Years === undefined),
            "Expected either Days or Years",
          ),
        ),
      ),
    }),
    v.check(
      ({ Days, Years }) => Days === undefined || Years === undefined,
      "Expected Days or Years, not both",
    ),
    v.check(
      ({ Days, Years, DefaultEventHold }) =>
        Boolean(Days ?? Years ?? DefaultEventHold),
      "Expected Days, Years or a DefaultEventHold",
    ),
  ),
});

export type BucketObjectLockRule = v.InferOutput<typeof ruleValue>;

export type BucketObjectLockConfigurationSchema = AwsSchema<{
  Key: { Bucket: string };
  CreateParams: { Bucket: string; Rule?: BucketObjectLockRule };
  UpdateParams: { Rule?: BucketObjectLockRule };
  ReadResult: { Bucket: string; Rule?: BucketObjectLockRule };
}>;

const bucketObjectLockConfiguration =
  resource<BucketObjectLockConfigurationSchema>({
    type: "aws/s3/BucketObjectLockConfiguration",
    provider: "@notation/aws/resources",
    deletes: ({ Rule }) =>
      Rule ? "default retention, which protects new objects" : false,
    untested: true,
    // A put replaces the default retention, whoever set it.
    requireCreateResult: true,
    // Object Lock belongs to the bucket. A new bucket doesn't have it.
    blocksDeleteOf: [Bucket.type],
  });

const put = (Rule?: BucketObjectLockRule) => (target: BucketTarget) =>
  s3Client().putObjectLockConfiguration({
    ...target,
    ObjectLockConfiguration: { ObjectLockEnabled: "Enabled", Rule },
  });

type LiveRule =
  GetObjectLockConfigurationOutput["ObjectLockConfiguration"]["Rule"];

const readRule = async (target: BucketTarget): Promise<LiveRule> => {
  const { Rule } = (await s3Client().getObjectLockConfiguration(target))
    .ObjectLockConfiguration;
  return Rule?.DefaultRetention && Rule;
};

/**
 * Untested. Replacement is disabled. Turns on Object Lock for a bucket, and
 * sets the retention that new objects get. Nobody can turn Object Lock off
 * again. Create fails if the bucket already has a default retention, and deploy
 * doesn't take it over. If someone else sets one between the read and the
 * create, deploy overwrites it. Delete removes the default retention, leaves
 * Object Lock on, and doesn't change the retention of an object.
 *
 * Follows the blueprint `aws/s3/object-lock-configuration` at version 1.3.0.
 */
export const BucketObjectLockConfiguration = bucketObjectLockConfiguration
  .defineSchema({
    /** A bucket with versioning. */
    Bucket: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.string(),
    },
    /**
     * The retention of new objects. Without it, deploy neither reads nor
     * changes the default retention, and an object is only locked if its upload
     * asks for it.
     */
    Rule: {
      propertyType: "param",
      presence: "optional",
      value: ruleValue,
    },
  } as const)
  .defineOperations({
    // A bucket can have Object Lock without a default retention, such as after
    // a destroy. Nobody loses anything if deploy then sets one.
    create: ({ Bucket, Rule }, context) =>
      createSetting({
        Bucket,
        context,
        isTaken: async (target) => {
          try {
            return Boolean(await readRule(target));
          } catch (error) {
            if (isOff(error)) return false;
            throw error;
          }
        },
        takenMessage: settingTaken(
          Bucket,
          "a default retention of Object Lock",
          "remove the default retention",
        ),
        write: put(Rule),
        mayPass: versioningOff,
      }),

    // S3 answers that a bucket without Object Lock has no configuration.
    read: async ({ Bucket }, _context, params) => {
      const Rule = await readSetting(
        "BucketObjectLockConfiguration",
        Bucket,
        readRule,
      );
      return {
        Bucket,
        // A removed rule has to count as a change.
        ...(params?.Rule && {
          Rule: (Rule ?? null) as BucketObjectLockRule,
        }),
      };
    },

    // The rule is in the patch as undefined when config stopped setting it, and
    // also when config never had one. Then the one in S3 is someone else's.
    update: async ({ Bucket }, patch, { Rule }, state, context) => {
      if (!("Rule" in patch) || (!Rule && !state.Rule)) return;
      await updateSetting({
        Bucket,
        context,
        write: put(Rule),
        mayPass: versioningOff,
      });
    },

    // A put would turn Object Lock on for a bucket that doesn't have it, and S3
    // can't turn it off again. So this writes only if there is a rule to remove.
    delete: ({ Bucket }, state) =>
      resetSetting(Bucket, async (target) => {
        if (state.Rule && (await readRule(target))) await put()(target);
      }),
  });

export type BucketObjectLockConfigurationInstance = InstanceType<
  typeof BucketObjectLockConfiguration
>;

const isOff = (error: unknown) =>
  s3Error(error)?.code === "ObjectLockConfigurationNotFoundError";

// Deploy can have turned versioning on a moment ago.
const versioningOff: PassingRefusal = {
  matches: (error) => s3Error(error)?.code === "InvalidBucketState",
  advice:
    'Set the VersioningConfiguration of the bucket to { Status: "Enabled" }.',
};
