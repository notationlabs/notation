// Generated from the blueprint cloudflare/r2/bucket at 1.0.0.
// The schema checks types, allowed values and required fields only. It doesn't
// check the other rules in the blueprint, such as constraints and refusals.

import * as v from "valibot";

export const EnablePublicAccessInput = v.object({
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
   * Whether anyone can read the bucket's objects through its r2.dev domain.
   *
   * Default: `false`.
   */
  managedDomain_enabled: v.boolean(),
});

export type EnablePublicAccessInput = v.InferOutput<
  typeof EnablePublicAccessInput
>;

export const GetPublicAccessInput = v.object({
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

export type GetPublicAccessInput = v.InferOutput<typeof GetPublicAccessInput>;

export const DisablePublicAccessInput = v.object({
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
   * Whether anyone can read the bucket's objects through its r2.dev domain.
   *
   * Default: `false`.
   */
  managedDomain_enabled: v.boolean(),
});

export type DisablePublicAccessInput = v.InferOutput<
  typeof DisablePublicAccessInput
>;

export const r2PublicAccessItems = {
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
    primaryKey: true,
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
   * The bucket's r2.dev domain.
   *
   * Constraint: `pub-<bucketId>.r2.dev`
   */
  Domain: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  /**
   * An identifier that Cloudflare gives the bucket. Only the managed domain calls return it.
   *
   * Constraint: 32 hexadecimal characters
   */
  BucketId: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

export type R2PublicAccessKey = {
  AccountId: v.InferOutput<(typeof r2PublicAccessItems)["AccountId"]["value"]>;
  BucketName: v.InferOutput<
    (typeof r2PublicAccessItems)["BucketName"]["value"]
  >;
  Jurisdiction: v.InferOutput<
    (typeof r2PublicAccessItems)["Jurisdiction"]["value"]
  >;
};

export type R2PublicAccessCreateParams = {
  AccountId: v.InferOutput<(typeof r2PublicAccessItems)["AccountId"]["value"]>;
  BucketName: v.InferOutput<
    (typeof r2PublicAccessItems)["BucketName"]["value"]
  >;
  Jurisdiction: v.InferOutput<
    (typeof r2PublicAccessItems)["Jurisdiction"]["value"]
  >;
};

export type R2PublicAccessUpdateParams = {};

export type R2PublicAccessReadResult = {
  Domain?: v.InferOutput<(typeof r2PublicAccessItems)["Domain"]["value"]>;
  BucketId?: v.InferOutput<(typeof r2PublicAccessItems)["BucketId"]["value"]>;
};
