// Generated from the blueprint cloudflare/r2/bucket at 1.1.0.
// The schema checks types, allowed values and required fields only. It doesn't
// check the other rules in the blueprint, such as constraints and refusals.

import * as v from "valibot";

export const CreateBucketInput = v.object({
  /** The account that owns the bucket. It is a path parameter of every call. */
  account_id: v.string(),
  /**
   * The jurisdiction in which R2 stores the bucket's objects.
   *
   * Default: `default`.
   */
  jurisdiction: v.optional(v.picklist(["default", "eu", "us", "fedramp"])),
  /**
   * The bucket's name. It is the {bucket_name} path parameter of every call on one bucket.
   *
   * Constraint: 3 to 63 characters of a-z, 0-9 and -. The first and last characters are a letter or a digit.
   */
  name: v.string(),
  /**
   * The region where the bucket is placed. Create takes it as `locationHint`; the responses return it as `location`.
   *
   * Default: chosen by the provider.
   */
  location: v.optional(
    v.picklist(["apac", "eeur", "enam", "weur", "wnam", "oc", "auto"]),
  ),
  /**
   * The storage class that R2 gives an uploaded object when the upload doesn't name one.
   *
   * Default: `Standard`.
   */
  storage_class: v.optional(v.picklist(["Standard", "InfrequentAccess"])),
});

export type CreateBucketInput = v.InferOutput<typeof CreateBucketInput>;

export const PatchBucketInput = v.object({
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
  jurisdiction: v.optional(v.picklist(["default", "eu", "us", "fedramp"])),
  /**
   * The storage class that R2 gives an uploaded object when the upload doesn't name one.
   *
   * Default: `Standard`.
   */
  storage_class: v.picklist(["Standard", "InfrequentAccess"]),
});

export type PatchBucketInput = v.InferOutput<typeof PatchBucketInput>;

export const GetBucketInput = v.object({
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
  jurisdiction: v.optional(v.picklist(["default", "eu", "us", "fedramp"])),
});

export type GetBucketInput = v.InferOutput<typeof GetBucketInput>;

export const DeleteBucketInput = v.object({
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
  jurisdiction: v.optional(v.picklist(["default", "eu", "us", "fedramp"])),
});

export type DeleteBucketInput = v.InferOutput<typeof DeleteBucketInput>;

export const r2BucketItems = {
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
   * The region where the bucket is placed. Create takes it as `locationHint`; the responses return it as `location`.
   *
   * Default: chosen by the provider.
   */
  LocationHint: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(["apac", "eeur", "enam", "weur", "wnam", "oc", "auto"]),
  },
  /**
   * The storage class that R2 gives an uploaded object when the upload doesn't name one.
   *
   * Default: `Standard`.
   */
  StorageClass: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(["Standard", "InfrequentAccess"]),
  },
  /**
   * The time the bucket was created.
   *
   * Constraint: An ISO 8601 time in UTC with milliseconds, such as `2026-11-28T23:01:27.589Z`.
   */
  CreationDate: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

export type R2BucketKey = {
  AccountId: v.InferOutput<(typeof r2BucketItems)["AccountId"]["value"]>;
  BucketName: v.InferOutput<(typeof r2BucketItems)["BucketName"]["value"]>;
  Jurisdiction: v.InferOutput<(typeof r2BucketItems)["Jurisdiction"]["value"]>;
};

export type R2BucketCreateParams = {
  AccountId: v.InferOutput<(typeof r2BucketItems)["AccountId"]["value"]>;
  BucketName: v.InferOutput<(typeof r2BucketItems)["BucketName"]["value"]>;
  Jurisdiction: v.InferOutput<(typeof r2BucketItems)["Jurisdiction"]["value"]>;
  LocationHint?: v.InferOutput<(typeof r2BucketItems)["LocationHint"]["value"]>;
  StorageClass: v.InferOutput<(typeof r2BucketItems)["StorageClass"]["value"]>;
};

export type R2BucketUpdateParams = {
  StorageClass: v.InferOutput<(typeof r2BucketItems)["StorageClass"]["value"]>;
};

export type R2BucketReadResult = {
  CreationDate?: v.InferOutput<(typeof r2BucketItems)["CreationDate"]["value"]>;
};
