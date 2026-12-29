import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  GetBucketLockOutput,
  PutBucketLockInput,
} from "@notation/blueprints-cloudflare/r2";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { r2 } from "src/api/r2";
import { bucketLagError } from "./bucket-lag";
import { inBucketQueue } from "./bucket-queue";
import { bucketRequest } from "./bucket-request";
import { jurisdictionSchema, type Jurisdiction } from "./jurisdiction";
import { R2Bucket, type R2BucketInstance } from "./r2-bucket";

type ApiRule = PutBucketLockInput["rules"][number];

type StoredRule = GetBucketLockOutput["rules"][number];

const DATE =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2}))?$/;

/**
 * Returns whether `date` is a day that exists, or a time on one. Cloudflare
 * takes 2030-02-30 as 2 March, and a time without a zone as UTC.
 */
function isLockDate(date: string): boolean {
  if (!DATE.test(date) || Number.isNaN(Date.parse(date))) return false;
  const day = date.slice(0, 10);
  return new Date(day).toISOString().startsWith(day);
}

const conditionSchema = v.variant("Type", [
  /** Locks each object until it has reached an age, counted from its upload. */
  v.strictObject({
    Type: v.literal("Age"),
    MaxAgeSeconds: v.pipe(
      v.number(),
      v.safeInteger("MaxAgeSeconds must be a whole number of seconds."),
      v.minValue(1, "MaxAgeSeconds must be at least 1."),
    ),
  }),
  /** Locks the objects until a date. */
  v.strictObject({
    Type: v.literal("Date"),
    Date: v.pipe(
      v.string(),
      v.check(
        isLockDate,
        "A lock date must be a day, such as 2031-06-15, or a time with a time zone, such as 2031-06-15T08:30:00Z.",
      ),
    ),
  }),
  /** Locks the objects for as long as the rule exists and is enabled. */
  v.strictObject({ Type: v.literal("Indefinite") }),
]);

// `exactOptional` refuses a property that is set to `undefined`. The read
// leaves the property out, and deploy counts that as a difference, so each
// deploy would plan an update.
const ruleSchema = v.strictObject({
  /** The rule's id, unique within the bucket: 1 to 255 UTF-16 code units. */
  Id: v.pipe(
    v.string(),
    v.minLength(1, "A lock rule id can't be empty."),
    v.maxLength(255, "A lock rule id can be at most 255 characters."),
  ),
  /** Whether the rule applies. Disabling a rule unlocks its objects at once. */
  Enabled: v.boolean(),
  /**
   * The start of the keys of the objects that the rule locks. Without a
   * prefix, the rule locks every object.
   */
  Prefix: v.exactOptional(v.string()),
  /** How long the objects stay locked. */
  Condition: conditionSchema,
});

const rulesSchema = v.pipe(
  v.array(ruleSchema),
  v.minLength(
    1,
    "A lock configuration needs at least one rule. To remove the rules, remove the R2BucketLockConfiguration resource.",
  ),
  v.maxLength(1000, "A bucket can have at most 1000 lock rules."),
  // Cloudflare accepts rules with the same id, but for a bucket in some
  // locations it stores only the last of them, without an error.
  v.check(
    (rules) => new Set(rules.map((rule) => rule.Id)).size === rules.length,
    "Two lock rules of a bucket can't have the same id.",
  ),
  // Cloudflare tells a rule without a prefix from a rule with an empty one.
  v.check(
    (rules) => new Set(rules.map((rule) => rule.Prefix)).size === rules.length,
    "Two lock rules of a bucket can't have the same prefix.",
  ),
);

type Rule = v.InferOutput<typeof ruleSchema>;

type R2BucketLockConfigurationKey = {
  AccountId: string;
  BucketName: string;
  Jurisdiction: Jurisdiction;
};

type R2BucketLockConfigurationParams = { Rules: Rule[] };

export type R2BucketLockConfigurationSchema = {
  Key: R2BucketLockConfigurationKey;
  CreateParams: R2BucketLockConfigurationKey & R2BucketLockConfigurationParams;
  UpdateParams: R2BucketLockConfigurationParams;
  ReadResult: {};
};

export type R2BucketLockConfigurationDependencies = {
  bucket: R2BucketInstance;
};

const r2BucketLockConfiguration = resource<R2BucketLockConfigurationSchema>({
  type: "cloudflare/r2/R2BucketLockConfiguration",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // A bucket created again under the same name has no lock rules.
  blocksDeleteOf: [R2Bucket.type],
});

const r2BucketLockConfigurationSchema = r2BucketLockConfiguration.defineSchema({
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
    primaryKey: true,
    value: v.string(),
  },
  Jurisdiction: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: jurisdictionSchema,
  },
  /** The bucket's lock rules, 1 to 1000 of them, each with its own id and prefix. */
  Rules: {
    propertyType: "param",
    presence: "required",
    value: rulesSchema,
  },
} as const);

// Cloudflare returns the rules ordered by id, and compares ids by UTF-16 code
// unit or by UTF-8 byte, which depends on the bucket's location. The order has
// no effect, so both the config and the read are put in the same order here.
const orderById = (rules: Rule[]): Rule[] =>
  rules.toSorted((a, b) => (a.Id < b.Id ? -1 : a.Id > b.Id ? 1 : 0));

/**
 * Returns the rules of the config as the read returns them: ordered by id,
 * with each date in UTC with milliseconds.
 */
function storedRules(rules: Rule[]): Rule[] {
  // The validator of `Rules` reports invalid rules after `deriveParams`.
  if (!v.is(rulesSchema, rules)) return rules;
  return orderById(
    rules.map((rule) =>
      rule.Condition.Type === "Date"
        ? {
            ...rule,
            Condition: {
              ...rule.Condition,
              Date: new Date(rule.Condition.Date).toISOString(),
            },
          }
        : rule,
    ),
  );
}

function toApiCondition(condition: Rule["Condition"]): ApiRule["condition"] {
  switch (condition.Type) {
    case "Age":
      return { type: "Age", maxAgeSeconds: condition.MaxAgeSeconds };
    case "Date":
      return { type: "Date", date: condition.Date };
    case "Indefinite":
      return { type: "Indefinite" };
  }
}

function fromApiCondition(
  condition: StoredRule["condition"],
): Rule["Condition"] {
  switch (condition.type) {
    case "Age":
      return { Type: "Age", MaxAgeSeconds: condition.maxAgeSeconds };
    case "Date":
      return { Type: "Date", Date: condition.date };
    case "Indefinite":
      return { Type: "Indefinite" };
  }
}

const toApiRule = (rule: Rule): ApiRule => ({
  id: rule.Id,
  enabled: rule.Enabled,
  prefix: rule.Prefix,
  condition: toApiCondition(rule.Condition),
});

const fromApiRule = (rule: StoredRule): Rule => ({
  Id: rule.id,
  Enabled: rule.enabled,
  ...(rule.prefix !== undefined && { Prefix: rule.prefix }),
  Condition: fromApiCondition(rule.condition),
});

const putRequest = (
  key: R2BucketLockConfigurationKey,
  { Rules }: R2BucketLockConfigurationParams,
): PutBucketLockInput => ({
  ...bucketRequest(key),
  rules: Rules.map(toApiRule),
});

async function hasRules(key: R2BucketLockConfigurationKey): Promise<boolean> {
  try {
    const { rules } = await r2.getBucketLock(bucketRequest(key));
    return rules.length > 0;
  } catch (error) {
    const known = matchError(error, r2.getBucketLock);
    if (known?.kind === "not found") {
      throw bucketLagError(key.BucketName, error);
    }
    throw mapToStandardError(error, { known });
  }
}

/**
 * The lock rules of an R2 bucket, which stop objects from being overwritten
 * or deleted for a time. Cloudflare stores a bucket's rules as one list, so
 * this resource manages all of them, and an update replaces them. Removing a
 * rule unlocks its objects at once.
 *
 * Create fails when the bucket already has lock rules, so rules that were
 * set elsewhere aren't replaced, or deleted by a later destroy.
 *
 * Follows the blueprint `cloudflare/r2/lock` at version 1.0.0.
 */
export const R2BucketLockConfiguration = r2BucketLockConfigurationSchema
  .defineOperations({
    // Check first, as the PUT replaces the rules that exist. The queue makes
    // the check of a second configuration for the bucket see the first one's
    // rules. A not found of the bucket, from the check or the PUT, wrote
    // nothing, so the attempt after it checks again.
    create: async (params) => {
      await inBucketQueue(params, async () => {
        if (await hasRules(params)) {
          throw new Error(
            `The bucket ${params.BucketName} in the ${params.Jurisdiction} jurisdiction of the Cloudflare account ${params.AccountId} already has lock rules. Put all of the bucket's rules in one R2BucketLockConfiguration, or delete the existing rules and deploy again. Deleting a rule unlocks its objects at once.`,
          );
        }
        try {
          await r2.putBucketLock(putRequest(params, params));
        } catch (error) {
          const known = matchError(error, r2.putBucketLock);
          if (known?.kind === "not found") {
            throw bucketLagError(params.BucketName, error);
          }
          throw mapToStandardCreateError(error, { known });
        }
      });
    },

    // A bucket without lock rules reads as an empty list.
    read: async (key) => {
      try {
        const { rules } = await r2.getBucketLock(bucketRequest(key));
        if (rules.length > 0) {
          return { ...key, Rules: orderById(rules.map(fromApiRule)) };
        }
      } catch (error) {
        const known = matchError(error, r2.getBucketLock);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      throw new ResourceNotFoundError(
        "R2 bucket lock configuration was not found",
      );
    },

    update: async (key, _patch, params) => {
      try {
        await r2.putBucketLock(putRequest(key, params));
      } catch (error) {
        const known = matchError(error, r2.putBucketLock);
        if (known?.kind === "not found") {
          throw bucketLagError(key.BucketName, error);
        }
        throw mapToStandardError(error, { known });
      }
    },

    delete: async (key) => {
      try {
        await r2.deleteBucketLock(bucketRequest(key));
      } catch (error) {
        const known = matchError(error, r2.deleteBucketLock);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<R2BucketLockConfigurationDependencies>()
  .deriveParams(async ({ config, deps }) => {
    const key = {
      AccountId: deps.bucket.outputRef("AccountId"),
      BucketName: deps.bucket.outputRef("BucketName"),
      Jurisdiction: deps.bucket.outputRef("Jurisdiction"),
    };
    // The type of config leaves out each param that is in the return type, so
    // the cast keeps `Rules` in it.
    return { ...key, Rules: storedRules(config.Rules) } as typeof key;
  });

export type R2BucketLockConfigurationInstance = InstanceType<
  typeof R2BucketLockConfiguration
>;
