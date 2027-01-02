// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError, sameValue } from "@notation/resource";
import type { GetBucketNotificationConfigurationOutput } from "@notation/blueprints-aws-s3";
import { values } from "@notation/blueprints-aws-s3/notification-configuration";
import { s3Client } from "src/resources/utils/aws-clients";
import { isSet } from "src/resources/utils/is-set";
import { canonical } from "src/resources/utils/live-form";
import type { AwsSchema } from "src/resources/utils/types";
import type { BucketTarget } from "src/resources/s3-request";
import { Bucket } from "./bucket";
import {
  createSetting,
  readSetting,
  resetSetting,
  settingTaken,
  updateSetting,
  type PassingRefusal,
} from "./bucket-setting";

const arn = (service: string, text: string) =>
  v.pipe(
    v.string(),
    v.regex(new RegExp(`^arn:[a-z-]+:${service}:`), `Expected ${text}`),
  );

type FilterRule = { Name: string };
const isRule = (name: string) => (rule: FilterRule) =>
  rule.Name.toLowerCase() === name;

const filterValue = v.strictObject({
  Key: v.strictObject({
    FilterRules: v.pipe(
      v.array(
        v.strictObject({
          Name: v.picklist(
            values["QueueConfigurations[].Filter.Key.FilterRules[].Name"],
          ),
          Value: v.pipe(
            v.string(),
            v.regex(
              /^[\x21-\x7e]{1,1024}$/,
              "Expected 1 to 1,024 characters as they are in a URL, because S3 compares them with the encoded key. Write a space as + and encode other special characters",
            ),
          ),
        }),
      ),
      v.minLength(1, "Expected a rule. Leave out Filter for none"),
      v.check(
        (rules) =>
          rules.filter(isRule("prefix")).length <= 1 &&
          rules.filter(isRule("suffix")).length <= 1,
        "Expected at most one prefix and one suffix",
      ),
    ),
  }),
});

const entry = {
  /**
   * Identifies the entry. It must be unique in the bucket, also among the other
   * kinds of destination.
   */
  // Required, because S3 gives an entry without one another ID on each put.
  Id: v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
  Events: v.pipe(
    v.array(v.picklist(values["QueueConfigurations[].Events"])),
    v.minLength(1),
  ),
  /** Which objects the entry is for. Without it, it is for every object. */
  Filter: v.optional(filterValue),
};

const entries = <Entry extends v.GenericSchema>(value: Entry) =>
  v.pipe(
    v.array(value),
    v.minLength(1, "Expected an entry. Leave out the list for none"),
  );

const notificationItems = {
  /** The bucket whose events S3 sends. */
  Bucket: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.string(),
  },
  /** Sends events to SQS queues, whose policy must let S3 send messages. */
  QueueConfigurations: {
    propertyType: "param",
    presence: "optional",
    default: null,
    value: v.nullable(
      entries(
        v.strictObject({
          ...entry,
          QueueArn: arn("sqs", "the ARN of an SQS queue"),
        }),
      ),
    ),
  },
  /** Sends events to SNS topics, whose policy must let S3 publish. */
  TopicConfigurations: {
    propertyType: "param",
    presence: "optional",
    default: null,
    value: v.nullable(
      entries(
        v.strictObject({
          ...entry,
          TopicArn: arn("sns", "the ARN of an SNS topic"),
        }),
      ),
    ),
  },
  /** Invokes Lambda functions, which need a permission for S3. */
  LambdaFunctionConfigurations: {
    propertyType: "param",
    presence: "optional",
    default: null,
    value: v.nullable(
      entries(
        v.strictObject({
          ...entry,
          LambdaFunctionArn: arn("lambda", "the ARN of a Lambda function"),
        }),
      ),
    ),
  },
  /** `{}` sends every event of the bucket to EventBridge. */
  EventBridgeConfiguration: {
    propertyType: "param",
    presence: "optional",
    default: null,
    value: v.nullable(v.strictObject({})),
  },
} as const;

type Items = typeof notificationItems;
type Value<Name extends keyof Items> = v.InferOutput<Items[Name]["value"]>;

export type BucketNotificationConfigurationUpdateParams = {
  QueueConfigurations?: Value<"QueueConfigurations">;
  TopicConfigurations?: Value<"TopicConfigurations">;
  LambdaFunctionConfigurations?: Value<"LambdaFunctionConfigurations">;
  EventBridgeConfiguration?: Value<"EventBridgeConfiguration">;
};

type Settings = BucketNotificationConfigurationUpdateParams;

export type BucketNotificationConfigurationSchema = AwsSchema<{
  Key: { Bucket: string };
  CreateParams: { Bucket: string } & Settings;
  UpdateParams: Settings;
  ReadResult: { Bucket: string } & Settings;
}>;

const bucketNotificationConfiguration =
  resource<BucketNotificationConfigurationSchema>({
    type: "aws/s3/BucketNotificationConfiguration",
    provider: "@notation/aws/resources",
    deletes: false,
    // A put replaces the whole configuration, whoever wrote it.
    requireCreateResult: true,
    // S3 deletes the configuration with the bucket.
    blocksDeleteOf: [Bucket.type],
  });

const LISTS = [
  "QueueConfigurations",
  "TopicConfigurations",
  "LambdaFunctionConfigurations",
] as const;
const NAMES = [...LISTS, "EventBridgeConfiguration"] as const;

type Live = GetBucketNotificationConfigurationOutput;

const get = (target: BucketTarget) =>
  s3Client().getBucketNotificationConfiguration(target);

const isEmpty = (live: Live) =>
  !live.EventBridgeConfiguration && LISTS.every((name) => !live[name]?.length);

/** A put removes what it leaves out, so this always sends everything. */
const put = (settings: Settings) => (target: BucketTarget) =>
  s3Client().putBucketNotificationConfiguration({
    ...target,
    NotificationConfiguration: {
      QueueConfigurations: settings.QueueConfigurations ?? undefined,
      TopicConfigurations: settings.TopicConfigurations ?? undefined,
      LambdaFunctionConfigurations:
        settings.LambdaFunctionConfigurations ?? undefined,
      EventBridgeConfiguration: settings.EventBridgeConfiguration ?? undefined,
    },
  });

/**
 * Where a bucket sends its events: queues, topics, functions and EventBridge. A
 * bucket has one configuration, and deploy manages all of it. Create fails if
 * the bucket already sends events, and deploy doesn't take the configuration
 * over. If someone else writes one between the read and the create, deploy
 * overwrites it. Delete removes the whole configuration.
 *
 * Follows the blueprint `aws/s3/notification-configuration` at version 1.3.0.
 */
export const BucketNotificationConfiguration = bucketNotificationConfiguration
  .defineSchema(notificationItems)
  .defineOperations({
    create: ({ Bucket, ...settings }, context) =>
      createSetting({
        Bucket,
        context,
        isTaken: async (target) => !isEmpty(await get(target)),
        takenMessage: settingTaken(
          Bucket,
          "event notifications",
          "delete its notifications and turn EventBridge off",
        ),
        write: put(settings),
        mayPass: refusedDestination,
      }),

    read: async ({ Bucket }, _context, params) => {
      const live = await readSetting(
        "BucketNotificationConfiguration",
        Bucket,
        get,
      );
      if (isEmpty(live)) {
        throw new ResourceNotFoundError(
          "BucketNotificationConfiguration was not found",
        );
      }
      return {
        Bucket,
        ...(Object.fromEntries(
          NAMES.map((name) => [name, observed(live[name], params?.[name])]),
        ) as Settings),
      };
    },

    update: ({ Bucket }, _patch, { ...settings }, _state, context) =>
      updateSetting({
        Bucket,
        context,
        write: put(settings),
        mayPass: refusedDestination,
      }),

    delete: ({ Bucket }) => resetSetting(Bucket, put({})),

    deriveParams: ({ config }) => {
      if (NAMES.some((name) => isSet(config, name))) return {};
      throw new Error(
        `Expected at least one destination: ${NAMES.join(", ")}.`,
      );
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this BucketNotificationConfiguration would stop the events of the bucket, and S3 doesn't send the missed ones later. For another bucket, declare another one with its own ID."
        : undefined,
  });

export type BucketNotificationConfigurationInstance = InstanceType<
  typeof BucketNotificationConfiguration
>;

const ORDERED = new Set<string>();

/**
 * Returns the value of config if S3 has the same. S3 writes the name of a
 * filter rule as `Prefix` or `Suffix`. The order of the entries, events and
 * rules has no meaning, because S3 refuses entries that overlap.
 */
function observed(live: unknown, sent: unknown): unknown {
  const actual = Array.isArray(live) && live.length === 0 ? null : live;
  return sent && sameValue(comparable(actual), comparable(sent))
    ? sent
    : (actual ?? null);
}

const comparable = (value: unknown) =>
  canonical(
    Array.isArray(value)
      ? value.map(({ Filter, ...rest }) => ({
          ...rest,
          rules: (Filter?.Key?.FilterRules ?? []).map((rule: any) => ({
            ...rule,
            Name: String(rule.Name).toLowerCase(),
          })),
        }))
      : value,
    ORDERED,
  );

// S3 sends a test to each destination. It can take a moment until a new
// destination, or the permission for it, works everywhere.
const refusedDestination: PassingRefusal = {
  matches: (error) =>
    error instanceof Error &&
    error.message.includes(
      "Unable to validate the following destination configurations",
    ),
  advice:
    "Check that each queue, topic and function exists, and that its policy lets s3.amazonaws.com use it. An encrypted queue or topic needs a customer managed KMS key that S3 can use.",
};
