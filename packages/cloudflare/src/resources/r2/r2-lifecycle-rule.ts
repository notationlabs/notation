import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-cloudflare";
import type {
  GetBucketLifecycleOutput,
  PutBucketLifecycleInput,
} from "@notation/blueprints-cloudflare/r2";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { r2 } from "src/api/r2";
import { jurisdictionSchema, type Jurisdiction } from "./jurisdiction";
import { R2Bucket, type R2BucketInstance } from "./r2-bucket";

type StoredRule = GetBucketLifecycleOutput["rules"][number];

type StoredCondition = NonNullable<
  StoredRule["deleteObjectsTransition"]
>["condition"];

type PutRule = PutBucketLifecycleInput["rules"][number];

type PutCondition = NonNullable<
  PutRule["deleteObjectsTransition"]
>["condition"];

// Cloudflare stores any whole number. A delete rule with an age of 0 or less
// deletes objects in the same pass as one with an age of 1.
const ageSchema = v.pipe(v.number(), v.integer());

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

const conditionSchema = v.variant("Type", [
  v.strictObject({ Type: v.literal("Age"), MaxAge: ageSchema }),
  v.strictObject({ Type: v.literal("Date"), Date: dateSchema }),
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
  // A bucket created again under the same name has only Cloudflare's
  // default rule.
  blocksDeleteOf: [R2Bucket.type],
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
  /** When the rule deletes objects: at an age in seconds, or on a date. */
  DeleteObjectsTransition: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({ Condition: conditionSchema }),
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

// The read returns `maxAge` for an `Age` condition and `date` for a `Date`
// condition, because the PUT sends them. The client types both as optional.
// A condition without its member can't be written as a param, so it throws.
function fromApiCondition(
  condition: StoredCondition,
  key: R2LifecycleRuleKey,
): Condition {
  if (condition.type === "Age" && condition.maxAge !== undefined) {
    return { Type: "Age", MaxAge: condition.maxAge };
  }
  if (condition.type === "Date" && condition.date !== undefined) {
    return { Type: "Date", Date: fromApiDate(condition.date) };
  }
  throw new Error(
    `Cloudflare returned the lifecycle rule ${JSON.stringify(key.RuleId)} of the ${bucketOf(key)} with a condition of type ${condition.type} that has no ${condition.type === "Age" ? "maxAge" : "date"}: ${JSON.stringify(condition)}`,
  );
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

function fromApiRule(
  rule: StoredRule,
  key: R2LifecycleRuleKey,
): R2LifecycleRuleParams {
  return {
    Enabled: rule.enabled,
    Prefix: rule.conditions.prefix,
    DeleteObjectsTransition: rule.deleteObjectsTransition && {
      Condition: fromApiCondition(rule.deleteObjectsTransition.condition, key),
    },
    AbortMultipartUploadsTransition: rule.abortMultipartUploadsTransition && {
      Condition: {
        Type: "Age",
        MaxAge: rule.abortMultipartUploadsTransition.condition.maxAge,
      },
    },
    StorageClassTransitions: rule.storageClassTransitions?.map(
      (transition) => ({
        Condition: fromApiCondition(transition.condition, key),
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

const bucketRequest = (key: R2LifecycleRuleKey) => ({
  account_id: key.AccountId,
  bucket_name: key.BucketName,
  "cf-r2-jurisdiction": key.Jurisdiction,
});

/**
 * Returns the bucket's lifecycle rules, or `undefined` if the bucket doesn't
 * exist.
 */
async function getRules(
  key: R2LifecycleRuleKey,
): Promise<StoredRule[] | undefined> {
  try {
    return (await r2.getBucketLifecycle(bucketRequest(key))).rules;
  } catch (error) {
    const known = matchError(error, r2.getBucketLifecycle);
    if (known?.kind === "not found") return undefined;
    return mapToStandardError(error, { known });
  }
}

async function rulesOf(key: R2LifecycleRuleKey): Promise<StoredRule[]> {
  const rules = await getRules(key);
  if (!rules) {
    throw new Error(`The ${bucketOf(key)} doesn't exist.`);
  }
  return rules;
}

/** Replaces all of the bucket's lifecycle rules with `rules`. */
async function putRules(key: R2LifecycleRuleKey, rules: PutRule[]) {
  try {
    await r2.putBucketLifecycle({ ...bucketRequest(key), rules });
  } catch (error) {
    mapToStandardError(error);
  }
}

/**
 * One lifecycle rule of an R2 bucket. Cloudflare stores a bucket's rules as
 * one list, so each operation reads the list, changes this rule, and writes
 * the list back. Rules that other resources or the dashboard manage are
 * kept. Deploy runs one operation at a time, so two rules of one deploy
 * don't overwrite each other, but a change made elsewhere between the read
 * and the write is lost.
 *
 * A new bucket has Cloudflare's rule `Default Multipart Abort Rule`, which
 * aborts multipart uploads after seven days. This resource leaves it alone,
 * and can't manage it: create fails for its id, as for any existing id.
 *
 * Create fails when the bucket already has a rule with the id. Objects are
 * typically removed within 24 hours of their expiry.
 *
 * Follows the blueprint `cloudflare/r2/bucket` at version 2.2.0.
 */
export const R2LifecycleRule = r2LifecycleRuleSchema
  .defineOperations({
    // Check first, so an existing rule isn't taken as this create's. The
    // check is outside the create's `try`: if it throws, nothing was written.
    create: async (params) => {
      const { AccountId, BucketName, Jurisdiction, RuleId, ...rest } = params;
      const key = { AccountId, BucketName, Jurisdiction, RuleId };
      checkHasTransition(key, rest);
      const rules = await rulesOf(key);
      if (rules.some((rule) => rule.id === RuleId)) {
        throw new Error(
          `The ${bucketOf(key)} already has a lifecycle rule with the id ${JSON.stringify(RuleId)}. Give the rule another id, or delete the existing rule and deploy again.`,
        );
      }
      try {
        await r2.putBucketLifecycle({
          ...bucketRequest(key),
          rules: [...rules, toApiRule(RuleId, rest)],
        });
      } catch (error) {
        mapToStandardCreateError(error);
      }
    },

    read: async (key) => {
      const rules = await getRules(key);
      const rule = rules?.find((rule) => rule.id === key.RuleId);
      if (!rule) {
        throw new ResourceNotFoundError("R2 lifecycle rule was not found");
      }
      return { ...key, ...fromApiRule(rule, key) };
    },

    update: async (key, _patch, params) => {
      checkHasTransition(key, params);
      const rules = await rulesOf(key);
      const updated = toApiRule(key.RuleId, params);
      await putRules(key, [
        ...rules.filter((rule) => rule.id !== key.RuleId),
        updated,
      ]);
    },

    delete: async (key) => {
      const rules = await getRules(key);
      if (!rules?.some((rule) => rule.id === key.RuleId)) return;
      await putRules(
        key,
        rules.filter((rule) => rule.id !== key.RuleId),
      );
    },
  })
  .requireDependencies<R2LifecycleRuleDependencies>()
  .deriveParams(async ({ deps }) => ({
    AccountId: deps.bucket.output.AccountId,
    BucketName: deps.bucket.output.BucketName,
    Jurisdiction: deps.bucket.output.Jurisdiction,
  }));

export type R2LifecycleRuleInstance = InstanceType<typeof R2LifecycleRule>;
