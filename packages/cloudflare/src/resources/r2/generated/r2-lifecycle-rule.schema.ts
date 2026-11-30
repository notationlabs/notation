// Generated from the blueprint cloudflare/r2/bucket at 1.1.0.
// The schema checks types, allowed values and required fields only. It doesn't
// check the other rules in the blueprint, such as constraints and refusals.

import * as v from "valibot";

export const AddLifecycleRuleInput = v.object({
  /** The account that owns the bucket. It is a path parameter of every call. */
  account_id: v.string(),
  /**
   * The bucket's name. It is the {bucket_name} path parameter of every call on one bucket.
   *
   * Constraint: 3 to 63 characters of a-z, 0-9 and -. The first and last characters are a letter or a digit.
   */
  name: v.string(),
  /**
   * The jurisdiction in which R2 stores the bucket's objects.
   *
   * Default: `default`.
   */
  jurisdiction: v.picklist(["default", "eu", "us", "fedramp"]),
  /**
   * The rules that delete objects, abort multipart uploads, or move objects to Infrequent Access.
   *
   * Default: `[{"id":"Default Multipart Abort Rule","enabled":true,"conditions":{},"abortMultipartUploadsTransition":{"condition":{"type":"Age","maxAge":604800}}}]`.
   */
  lifecycle_rules: v.array(v.unknown()),
});

export type AddLifecycleRuleInput = v.InferOutput<typeof AddLifecycleRuleInput>;

export const ReplaceLifecycleRuleInput = v.object({
  /** The account that owns the bucket. It is a path parameter of every call. */
  account_id: v.string(),
  /**
   * The bucket's name. It is the {bucket_name} path parameter of every call on one bucket.
   *
   * Constraint: 3 to 63 characters of a-z, 0-9 and -. The first and last characters are a letter or a digit.
   */
  name: v.string(),
  /**
   * The jurisdiction in which R2 stores the bucket's objects.
   *
   * Default: `default`.
   */
  jurisdiction: v.picklist(["default", "eu", "us", "fedramp"]),
  /**
   * The rules that delete objects, abort multipart uploads, or move objects to Infrequent Access.
   *
   * Default: `[{"id":"Default Multipart Abort Rule","enabled":true,"conditions":{},"abortMultipartUploadsTransition":{"condition":{"type":"Age","maxAge":604800}}}]`.
   */
  lifecycle_rules: v.array(v.unknown()),
});

export type ReplaceLifecycleRuleInput = v.InferOutput<
  typeof ReplaceLifecycleRuleInput
>;

export const GetLifecycleRulesInput = v.object({
  /** The account that owns the bucket. It is a path parameter of every call. */
  account_id: v.string(),
  /**
   * The bucket's name. It is the {bucket_name} path parameter of every call on one bucket.
   *
   * Constraint: 3 to 63 characters of a-z, 0-9 and -. The first and last characters are a letter or a digit.
   */
  name: v.string(),
  /**
   * The jurisdiction in which R2 stores the bucket's objects.
   *
   * Default: `default`.
   */
  jurisdiction: v.picklist(["default", "eu", "us", "fedramp"]),
});

export type GetLifecycleRulesInput = v.InferOutput<
  typeof GetLifecycleRulesInput
>;

export const RemoveLifecycleRuleInput = v.object({
  /** The account that owns the bucket. It is a path parameter of every call. */
  account_id: v.string(),
  /**
   * The bucket's name. It is the {bucket_name} path parameter of every call on one bucket.
   *
   * Constraint: 3 to 63 characters of a-z, 0-9 and -. The first and last characters are a letter or a digit.
   */
  name: v.string(),
  /**
   * The jurisdiction in which R2 stores the bucket's objects.
   *
   * Default: `default`.
   */
  jurisdiction: v.picklist(["default", "eu", "us", "fedramp"]),
  /**
   * The rules that delete objects, abort multipart uploads, or move objects to Infrequent Access.
   *
   * Default: `[{"id":"Default Multipart Abort Rule","enabled":true,"conditions":{},"abortMultipartUploadsTransition":{"condition":{"type":"Age","maxAge":604800}}}]`.
   */
  lifecycle_rules: v.array(v.unknown()),
});

export type RemoveLifecycleRuleInput = v.InferOutput<
  typeof RemoveLifecycleRuleInput
>;

export const r2LifecycleRuleItems = {
  /** The account that owns the bucket. It is a path parameter of every call. */
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  /**
   * The bucket's name. It is the {bucket_name} path parameter of every call on one bucket.
   *
   * Constraint: 3 to 63 characters of a-z, 0-9 and -. The first and last characters are a letter or a digit.
   */
  BucketName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  /**
   * The jurisdiction in which R2 stores the bucket's objects.
   *
   * Default: `default`.
   */
  Jurisdiction: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.picklist(["default", "eu", "us", "fedramp"]),
  },
  /**
   * The rule's identifier.
   *
   * Constraint: 1 to 255 UTF-16 code units
   */
  RuleId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.string(),
  },
  /** Whether the rule is in effect. */
  Enabled: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  /**
   * The key prefix of the objects and uploads that the rule applies to. An empty prefix applies to all of them.
   *
   * Default: the read leaves it out.
   */
  Prefix: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** When the rule deletes objects. */
  DeleteObjectsTransition: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      /** An age in seconds or a date. */
      condition: v.variant("type", [
        v.object({
          type: v.literal("Age"),
          /** The age in seconds at which the rule deletes an object. */
          maxAge: v.pipe(v.number(), v.integer()),
          /** The date on which the rule deletes objects. */
          date: v.optional(v.string()),
        }),
        v.object({
          type: v.literal("Date"),
          /** The age in seconds at which the rule deletes an object. */
          maxAge: v.optional(v.pipe(v.number(), v.integer())),
          /** The date on which the rule deletes objects. */
          date: v.string(),
        }),
      ]),
    }),
  },
  /** When the rule aborts incomplete multipart uploads. */
  AbortMultipartUploadsTransition: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      /** An age in seconds. */
      condition: v.object({
        type: v.literal("Age"),
        /** The age in seconds at which the rule aborts an upload. */
        maxAge: v.pipe(v.number(), v.integer()),
      }),
    }),
  },
  /**
   * When the rule moves objects to another storage class.
   *
   * Constraint: 0 or 1 entries
   */
  StorageClassTransitions: {
    propertyType: "param",
    presence: "optional",
    value: v.array(
      v.object({
        /** An age in seconds or a date. */
        condition: v.variant("type", [
          v.object({
            type: v.literal("Age"),
            /** The age in seconds at which the rule moves an object. */
            maxAge: v.pipe(v.number(), v.integer()),
            /** The date on which the rule moves objects. */
            date: v.optional(v.string()),
          }),
          v.object({
            type: v.literal("Date"),
            /** The age in seconds at which the rule moves an object. */
            maxAge: v.optional(v.pipe(v.number(), v.integer())),
            /** The date on which the rule moves objects. */
            date: v.string(),
          }),
        ]),
        /** The storage class that the rule moves objects to. */
        storageClass: v.literal("InfrequentAccess"),
      }),
    ),
  },
} as const;

export type R2LifecycleRuleKey = {
  AccountId: v.InferOutput<(typeof r2LifecycleRuleItems)["AccountId"]["value"]>;
  BucketName: v.InferOutput<
    (typeof r2LifecycleRuleItems)["BucketName"]["value"]
  >;
  Jurisdiction: v.InferOutput<
    (typeof r2LifecycleRuleItems)["Jurisdiction"]["value"]
  >;
  RuleId: v.InferOutput<(typeof r2LifecycleRuleItems)["RuleId"]["value"]>;
};

export type R2LifecycleRuleCreateParams = {
  AccountId: v.InferOutput<(typeof r2LifecycleRuleItems)["AccountId"]["value"]>;
  BucketName: v.InferOutput<
    (typeof r2LifecycleRuleItems)["BucketName"]["value"]
  >;
  Jurisdiction: v.InferOutput<
    (typeof r2LifecycleRuleItems)["Jurisdiction"]["value"]
  >;
  RuleId: v.InferOutput<(typeof r2LifecycleRuleItems)["RuleId"]["value"]>;
  Enabled: v.InferOutput<(typeof r2LifecycleRuleItems)["Enabled"]["value"]>;
  Prefix?: v.InferOutput<(typeof r2LifecycleRuleItems)["Prefix"]["value"]>;
  DeleteObjectsTransition?: v.InferOutput<
    (typeof r2LifecycleRuleItems)["DeleteObjectsTransition"]["value"]
  >;
  AbortMultipartUploadsTransition?: v.InferOutput<
    (typeof r2LifecycleRuleItems)["AbortMultipartUploadsTransition"]["value"]
  >;
  StorageClassTransitions?: v.InferOutput<
    (typeof r2LifecycleRuleItems)["StorageClassTransitions"]["value"]
  >;
};

export type R2LifecycleRuleUpdateParams = {
  Enabled: v.InferOutput<(typeof r2LifecycleRuleItems)["Enabled"]["value"]>;
  Prefix?: v.InferOutput<(typeof r2LifecycleRuleItems)["Prefix"]["value"]>;
  DeleteObjectsTransition?: v.InferOutput<
    (typeof r2LifecycleRuleItems)["DeleteObjectsTransition"]["value"]
  >;
  AbortMultipartUploadsTransition?: v.InferOutput<
    (typeof r2LifecycleRuleItems)["AbortMultipartUploadsTransition"]["value"]
  >;
  StorageClassTransitions?: v.InferOutput<
    (typeof r2LifecycleRuleItems)["StorageClassTransitions"]["value"]
  >;
};

export type R2LifecycleRuleReadResult = {};
