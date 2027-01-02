import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  GetBucketLifecycleOutput,
  PutBucketLifecycleInput,
} from "@notation/blueprints-cloudflare/r2";
import { mapToStandardError } from "src/api/errors";
import { r2 } from "src/api/r2";
import { bucketLagError } from "./bucket-lag";
import { inBucketQueue } from "./bucket-queue";
import { bucketRequest, putBucketSetting } from "./bucket-request";
import { jurisdictionSchema, type Jurisdiction } from "./jurisdiction";
import { R2Bucket, type R2BucketInstance } from "./r2-bucket";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";

type StoredRule = GetBucketLifecycleOutput["rules"][number];

type StoredCondition = NonNullable<
  StoredRule["deleteObjectsTransition"]
>["condition"];

type PutRule = PutBucketLifecycleInput["rules"][number];

type PutCondition = NonNullable<
  PutRule["deleteObjectsTransition"]
>["condition"];

const ageSchema = v.pipe(v.number(), v.integer());

// Cloudflare stores a delete rule with a negative age, but then an upload that
// matches the rule fails with a server error, and so does each listing of the
// bucket's objects, until the rule is removed.
const deleteAgeSchema = v.pipe(
  ageSchema,
  v.minValue(
    0,
    "The MaxAge of DeleteObjectsTransition can't be negative. To turn the rule off, set Enabled to false.",
  ),
);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UTC_MILLISECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MIDNIGHT = "T00:00:00.000Z";

// Cloudflare returns each date as UTC with milliseconds. A day comes back as
// its midnight, which `fromApiDate` turns back into the day. Only the two
// forms that come back as they were sent are accepted. Midnight is accepted
// only as a day, since the read returns it as one.
const dateSchema = v.pipe(
  v.string(),
  v.check(
    (date) =>
      (DAY.test(date) || UTC_MILLISECONDS.test(date)) &&
      !Number.isNaN(Date.parse(date)) &&
      new Date(date).toISOString().startsWith(date.slice(0, 10)),
    "A lifecycle date must be a day, such as 2031-06-15, or a UTC time with milliseconds, such as 2031-06-15T08:30:00.000Z.",
  ),
  v.check(
    (date) => !date.endsWith(MIDNIGHT),
    "A lifecycle date at midnight UTC must be written as the day, such as 2031-06-15.",
  ),
);

const dateConditionSchema = v.strictObject({
  Type: v.literal("Date"),
  Date: dateSchema,
});

const conditionSchema = v.variant("Type", [
  v.strictObject({ Type: v.literal("Age"), MaxAge: ageSchema }),
  dateConditionSchema,
]);

const deleteConditionSchema = v.variant("Type", [
  v.strictObject({ Type: v.literal("Age"), MaxAge: deleteAgeSchema }),
  dateConditionSchema,
]);

type Condition = v.InferOutput<typeof conditionSchema>;

type R2LifecycleRuleKey = {
  AccountId: string;
  BucketName: string;
  Jurisdiction: Jurisdiction;
  RuleId: string;
};

type R2LifecycleRuleParams = {
  Enabled: boolean;
  Prefix?: string;
  DeleteObjectsTransition?: { Condition: Condition };
  AbortMultipartUploadsTransition?: {
    Condition: { Type: "Age"; MaxAge: number };
  };
  StorageClassTransitions?: {
    Condition: Condition;
    StorageClass: "InfrequentAccess";
  }[];
};

export type R2LifecycleRuleSchema = {
  Key: R2LifecycleRuleKey;
  CreateParams: R2LifecycleRuleKey & R2LifecycleRuleParams;
  UpdateParams: R2LifecycleRuleParams;
  ReadResult: {};
};

export type R2LifecycleRuleDependencies = {
  bucket: R2BucketInstance;
};

const r2LifecycleRule = resource<R2LifecycleRuleSchema>({
  type: "cloudflare/r2/R2LifecycleRule",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // A bucket created again under the same name has only Cloudflare's
  // default rule.
  blocksDeleteOf: [R2Bucket.type],
  // The read after the create can miss a bucket that was just created. See
  // `bucket-lag.ts`.
  readLagsCreate: true,
});

const r2LifecycleRuleSchema = r2LifecycleRule.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  BucketName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  Jurisdiction: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: jurisdictionSchema,
  },
  /**
   * The rule's id, unique within the bucket: 1 to 255 UTF-16 code units.
   * Ids are compared as they are, so `Logs` and `logs` are two rules.
   */
  RuleId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.minLength(1, "A lifecycle rule id can't be empty."),
      v.maxLength(255, "A lifecycle rule id can be at most 255 characters."),
    ),
  },
  /** Whether the rule is in effect. */
  Enabled: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  /**
   * The key prefix of the objects and uploads that the rule applies to.
   * Leave it out, or set it to an empty string, to apply the rule to all of
   * them.
   */
  Prefix: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /**
   * When the rule deletes objects: at an age in seconds, or on a date. An age
   * of 0 deletes every object that the rule applies to.
   */
  DeleteObjectsTransition: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({ Condition: deleteConditionSchema }),
  },
  /** The age in seconds at which the rule aborts a multipart upload. */
  AbortMultipartUploadsTransition: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({
      Condition: v.strictObject({ Type: v.literal("Age"), MaxAge: ageSchema }),
    }),
  },
  /**
   * When the rule moves objects to Infrequent Access: at most one entry. A
   * lifecycle rule can't move an object back to Standard.
   */
  StorageClassTransitions: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(
        v.strictObject({
          Condition: conditionSchema,
          StorageClass: v.literal("InfrequentAccess"),
        }),
      ),
      v.maxLength(
        1,
        "A lifecycle rule can have at most one storage class transition.",
      ),
    ),
  },
} as const);

function toApiCondition(condition: Condition): PutCondition {
  return condition.Type === "Age"
    ? { type: "Age", maxAge: condition.MaxAge }
    : { type: "Date", date: condition.Date };
}

function fromApiDate(date: string): string {
  return date.endsWith(MIDNIGHT) ? date.slice(0, 10) : date;
}

// The read returns a condition with only the property of its type.
function fromApiCondition(condition: StoredCondition): Condition {
  return condition.type === "Age"
    ? { Type: "Age", MaxAge: condition.maxAge }
    : { Type: "Date", Date: fromApiDate(condition.date) };
}

function toApiRule(id: string, params: R2LifecycleRuleParams): PutRule {
  return {
    id,
    enabled: params.Enabled,
    conditions: params.Prefix === undefined ? {} : { prefix: params.Prefix },
    deleteObjectsTransition: params.DeleteObjectsTransition && {
      condition: toApiCondition(params.DeleteObjectsTransition.Condition),
    },
    abortMultipartUploadsTransition: params.AbortMultipartUploadsTransition && {
      condition: {
        type: "Age",
        maxAge: params.AbortMultipartUploadsTransition.Condition.MaxAge,
      },
    },
    storageClassTransitions: params.StorageClassTransitions?.map(
      (transition) => ({
        condition: toApiCondition(transition.Condition),
        storageClass: transition.StorageClass,
      }),
    ),
  };
}

function fromApiRule(rule: StoredRule): R2LifecycleRuleParams {
  return {
    Enabled: rule.enabled,
    Prefix: rule.conditions.prefix,
    DeleteObjectsTransition: rule.deleteObjectsTransition && {
      Condition: fromApiCondition(rule.deleteObjectsTransition.condition),
    },
    AbortMultipartUploadsTransition: rule.abortMultipartUploadsTransition && {
      Condition: {
        Type: "Age",
        MaxAge: rule.abortMultipartUploadsTransition.condition.maxAge,
      },
    },
    StorageClassTransitions: rule.storageClassTransitions?.map(
      (transition) => ({
        Condition: fromApiCondition(transition.condition),
        StorageClass: transition.storageClass,
      }),
    ),
  };
}

const bucketOf = (key: R2LifecycleRuleKey) =>
  `bucket ${key.BucketName} in the ${key.Jurisdiction} jurisdiction of the Cloudflare account ${key.AccountId}`;

// Cloudflare refuses a rule with no transition only when the PUT is sent.
// The check runs first, so the message names the rule. Cloudflare accepts an
// empty list of storage class transitions as a rule's only transition, but
// such a rule does nothing, so it is refused here.
function checkHasTransition(
  key: R2LifecycleRuleKey,
  params: R2LifecycleRuleParams,
): void {
  if (
    !params.DeleteObjectsTransition &&
    !params.AbortMultipartUploadsTransition &&
    !params.StorageClassTransitions?.length
  ) {
    throw new Error(
      `The lifecycle rule ${JSON.stringify(key.RuleId)} for the ${bucketOf(key)} has no transition. Set DeleteObjectsTransition, AbortMultipartUploadsTransition or StorageClassTransitions.`,
    );
  }
}

/**
 * One lifecycle rule of an R2 bucket. Cloudflare stores a bucket's rules as
 * one list, so each operation reads the list, changes this rule, and writes
 * the list back. Rules that other resources or the dashboard manage are
 * kept. Deploy can change several rules at once, so the operations on one
 * bucket wait for each other, and don't overwrite each other's rules. A
 * change made elsewhere between the read and the write is lost.
 *
 * A new bucket has Cloudflare's rule `Default Multipart Abort Rule`, which
 * aborts multipart uploads after seven days. This resource leaves it alone,
 * and can't manage it: create fails for its id, as for any existing id.
 *
 * Create fails when the bucket already has a rule with the id. Cloudflare's
 * documentation says that objects are typically removed within 24 hours of
 * their expiry.
 *
 * Follows the blueprint `cloudflare/r2/lifecycle` at version 1.0.0.
 */
export const R2LifecycleRule = r2LifecycleRuleSchema
  .defineOperations({
    // Check first, so an existing rule isn't taken as this create's. The
    // check's errors go to `mapToStandardError`, not the create's mapper: if
    // the check throws, nothing was written. A not found of the bucket, from
    // the check or the PUT, wrote nothing either, so the attempt after it
    // reads the rules again.
    create: async (params) => {
      const { AccountId, BucketName, Jurisdiction, RuleId, ...rest } = params;
      const key = { AccountId, BucketName, Jurisdiction, RuleId };
      checkHasTransition(key, rest);
      await inBucketQueue(key, async () => {
        let rules: StoredRule[];
        try {
          ({ rules } = await r2.getBucketLifecycle(bucketRequest(key)));
        } catch (error) {
          const known = matchError(error, r2.getBucketLifecycle);
          if (known?.kind === "not found") {
            throw bucketLagError(key.BucketName, error);
          }
          throw mapToStandardError(error, { known });
        }
        if (rules.some((rule) => rule.id === RuleId)) {
          throw new Error(
            `The ${bucketOf(key)} already has a lifecycle rule with the id ${JSON.stringify(RuleId)}. Give the rule another id, or delete the existing rule and deploy again.`,
          );
        }
        await putBucketSetting(
          key,
          "lifecycle",
          { rules: [...rules, toApiRule(RuleId, rest)] },
          "create",
        );
      });
    },

    // Leaves out a prefix that the config doesn't have, so that the state shows
    // if an update can remove it.
    read: async (key, _context, params) => {
      try {
        const { rules } = await r2.getBucketLifecycle(bucketRequest(key));
        const rule = rules.find((rule) => rule.id === key.RuleId);
        if (rule) {
          const { Prefix, ...rest } = fromApiRule(rule);
          const isOurs = !params || params.Prefix !== undefined;
          return { ...key, ...rest, Prefix: isOurs ? Prefix : undefined };
        }
      } catch (error) {
        const known = matchError(error, r2.getBucketLifecycle);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      throw new ResourceNotFoundError("R2 lifecycle rule was not found");
    },

    // A not found of the bucket, from the GET or the PUT, wrote nothing, so
    // the attempt after it reads the rules again.
    update: async (key, patch, params, state) => {
      checkHasTransition(key, params);
      await inBucketQueue(key, async () => {
        let unset: Partial<R2LifecycleRuleParams> = {};
        try {
          const { rules } = await r2.getBucketLifecycle(bucketRequest(key));
          const live = rules.find((rule) => rule.id === key.RuleId);
          // The PUT replaces the rule, and would remove what the config leaves
          // out. Without the prefix, the rule would delete more objects.
          // After an update that failed, the patch can name a prefix that the
          // config never had.
          const { Prefix, ...rest } = patch;
          const hadPrefix =
            (state as Partial<R2LifecycleRuleParams>).Prefix !== undefined;
          unset = unsetSettings<R2LifecycleRuleParams>(
            hadPrefix ? patch : rest,
            params,
            live ? fromApiRule(live) : {},
            [
              "Prefix",
              "DeleteObjectsTransition",
              "AbortMultipartUploadsTransition",
              "StorageClassTransitions",
            ],
          );
          const { Prefix: _, ...transitions } = unset;
          const names = Object.keys(transitions);
          const next = { ...params, ...unset }.Prefix ?? "";
          if (names.length && next !== (live?.conditions.prefix ?? "")) {
            throw new Error(
              `The lifecycle rule ${JSON.stringify(key.RuleId)} has settings that your code leaves out: ${names.join(", ")}. With the new Prefix, they would apply to other objects, and could delete them. Add them to your code, or remove them in the Cloudflare dashboard.`,
            );
          }
          await putBucketSetting(
            key,
            "lifecycle",
            {
              rules: [
                ...rules.filter((rule) => rule.id !== key.RuleId),
                toApiRule(key.RuleId, { ...params, ...unset }),
              ],
            },
            "update",
          );
        } catch (error) {
          const known = matchError(error, r2.getBucketLifecycle);
          if (known?.kind === "not found") {
            throw bucketLagError(key.BucketName, error);
          }
          throw explainUnsetSettings(
            mapToStandardError(error, { known }),
            unset,
          );
        }
      });
    },

    delete: async (key) => {
      await inBucketQueue(key, async () => {
        try {
          const { rules } = await r2.getBucketLifecycle(bucketRequest(key));
          if (!rules.some((rule) => rule.id === key.RuleId)) return;
          await putBucketSetting(
            key,
            "lifecycle",
            {
              rules: rules.filter((rule) => rule.id !== key.RuleId),
            },
            "delete",
          );
        } catch (error) {
          const known = matchError(error, r2.getBucketLifecycle);
          if (known?.kind === "not found") {
            return;
          }
          throw mapToStandardError(error, { known });
        }
      });
    },
  })
  .requireDependencies<R2LifecycleRuleDependencies>()
  .deriveParams(async ({ deps }) => ({
    AccountId: deps.bucket.outputRef("AccountId"),
    BucketName: deps.bucket.outputRef("BucketName"),
    Jurisdiction: deps.bucket.outputRef("Jurisdiction"),
  }));

export type R2LifecycleRuleInstance = InstanceType<typeof R2LifecycleRule>;
