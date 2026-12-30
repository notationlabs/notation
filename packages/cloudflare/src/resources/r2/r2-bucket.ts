import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  values,
  type BucketLocationHint,
} from "@notation/blueprints-cloudflare/r2/bucket";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { r2 } from "src/api/r2";
import { refuseReplace } from "src/resources/refuse-replace";
import { bucketRequest } from "./bucket-request";
import { jurisdictionSchema, type Jurisdiction } from "./jurisdiction";

// Cloudflare accepts each region in either case, and `auto` only in
// lowercase. With `auto`, Cloudflare chooses, as it does when the hint is
// left out.
const locationHintSchema = v.picklist(
  [
    // The regions in uppercase, as Cloudflare returns them.
    ...values.location,
    // The regions in lowercase, and `auto`.
    ...values.locationHint,
  ],
  `Invalid location hint: expected one of ${values.location.join(", ")} in uppercase or lowercase, or auto`,
);

type LocationHint = v.InferOutput<typeof locationHintSchema>;

const storageClassSchema = v.picklist(values.storage_class);

type StorageClass = v.InferOutput<typeof storageClassSchema>;

type R2BucketKey = {
  AccountId: string;
  BucketName: string;
  Jurisdiction: Jurisdiction;
};

type R2BucketParams = {
  LocationHint?: LocationHint;
  StorageClass: StorageClass;
};

export type R2BucketSchema = {
  Key: R2BucketKey;
  CreateParams: R2BucketKey & R2BucketParams;
  UpdateParams: R2BucketParams;
  ReadResult: {};
};

const r2Bucket = resource<R2BucketSchema>({
  type: "cloudflare/r2/R2Bucket",
  provider: "@notation/cloudflare/resources",
  deletes: false,
});

const r2BucketSchema = r2Bucket.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: (previous, desired) =>
      `CLOUDFLARE_ACCOUNT_ID is ${desired}, but this R2 bucket was created in the account ${previous}. An R2 bucket can't move to another account, and replacing it would delete the old bucket first. Set CLOUDFLARE_ACCOUNT_ID back to ${previous} to keep the bucket. To start fresh in the other account, first run \`notation destroy\` with the old account, or deploy to another stage.`,
    value: v.string(),
  },
  /**
   * 3 to 63 lowercase letters, digits and hyphens. The name can't start or
   * end with a hyphen.
   */
  BucketName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    rejectReplace: (previous, desired) =>
      `The bucket name is ${desired}, but this R2 bucket was created as ${previous}. An R2 bucket can't be renamed, and replacing it would delete the old bucket first. Set the name back to ${previous} to keep the bucket. To start fresh, first run \`notation destroy\`, or deploy to another stage.`,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/,
        "An R2 bucket name must be 3 to 63 lowercase letters, digits and hyphens, and can't start or end with a hyphen.",
      ),
    ),
  },
  /**
   * Where Cloudflare stores the bucket's objects. Every request for the
   * bucket names its jurisdiction, so it is part of the key.
   */
  Jurisdiction: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: (previous, desired) =>
      `The jurisdiction is ${desired}, but this R2 bucket was created in the ${previous} jurisdiction. An R2 bucket can't move to another jurisdiction, and replacing it would delete the old bucket first. Set the jurisdiction back to ${previous} to keep the bucket. To start fresh in the other jurisdiction, first run \`notation destroy\`, or deploy to another stage.`,
    value: jurisdictionSchema,
  },
  /**
   * Where Cloudflare places the bucket when it creates it: `apac`, `eeur`,
   * `enam`, `weur`, `wnam` or `oc`, in either case, or `auto`. Cloudflare can
   * place it elsewhere, so the read doesn't return the hint. A change to the
   * hint doesn't move a bucket that exists.
   */
  LocationHint: {
    propertyType: "param",
    presence: "optional",
    hidden: true,
    value: locationHintSchema,
  },
  /** The storage class of new objects, unless an upload sets another. */
  StorageClass: {
    propertyType: "param",
    presence: "required",
    value: storageClassSchema,
  },
} as const);

const inAccount = (key: R2BucketKey) =>
  `the ${key.Jurisdiction} jurisdiction of the Cloudflare account ${key.AccountId}`;

const alreadyExists = (key: R2BucketKey) =>
  `A bucket named ${key.BucketName} already exists in ${inAccount(key)}. Give the bucket another name, or delete the existing bucket and deploy again.`;

/**
 * An R2 bucket. Create fails when a bucket with the name already exists in
 * the account and jurisdiction. Cloudflare blocks the name of a deleted
 * bucket for 60 seconds, and a create in that time is tried again. A bucket
 * created again with the name of a deleted bucket can keep the old bucket's
 * location, whatever the location hint is. Cloudflare deletes only a bucket
 * without objects, incomplete multipart uploads and event notification rules.
 *
 * Follows the blueprint `cloudflare/r2/bucket` at version 3.0.0.
 */
export const R2Bucket = r2BucketSchema.defineOperations({
  // Check first, so an existing bucket isn't taken as this create's. The
  // check's errors go to `mapToStandardError`, not the create's mapper: if
  // the check throws, nothing was created.
  create: async (params) => {
    let found = true;
    try {
      await r2.getBucket(bucketRequest(params));
    } catch (error) {
      const known = matchError(error, r2.getBucket);
      if (known?.kind !== "not found") {
        throw mapToStandardError(error, { known });
      }
      found = false;
    }
    if (found) throw new Error(alreadyExists(params));
    try {
      await r2.createBucket({
        account_id: params.AccountId,
        "cf-r2-jurisdiction": params.Jurisdiction,
        name: params.BucketName,
        // The client types the hint in lowercase.
        locationHint: params.LocationHint?.toLowerCase() as
          BucketLocationHint | undefined,
        storageClass: params.StorageClass,
      });
    } catch (error) {
      // A plain error, so that deploy doesn't take the bucket over: the
      // bucket may belong to something that notation doesn't manage.
      if (matchError(error, r2.createBucket)?.kind === "already exists") {
        throw new Error(alreadyExists(params), { cause: error });
      }
      throw mapToStandardCreateError(error);
    }
  },

  read: async (key) => {
    try {
      const bucket = await r2.getBucket(bucketRequest(key));
      return {
        AccountId: key.AccountId,
        BucketName: key.BucketName,
        Jurisdiction: key.Jurisdiction,
        StorageClass: bucket.storage_class,
      };
    } catch (error) {
      const known = matchError(error, r2.getBucket);
      if (known?.kind !== "not found") {
        throw mapToStandardError(error, { known });
      }
    }
    throw new ResourceNotFoundError("R2 bucket was not found");
  },

  // StorageClass is the only param that an update can change, so the update
  // always sends the PATCH. Objects that the bucket has keep their storage
  // class.
  update: async (key, _patch, params) => {
    try {
      await r2.updateBucket({
        ...bucketRequest(key),
        "cf-r2-storage-class": params.StorageClass,
      });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: async (key) => {
    try {
      await r2.deleteBucket(bucketRequest(key));
    } catch (error) {
      const known = matchError(error, r2.deleteBucket);
      if (known?.kind === "not found") return;
      if (known?.code === "10008") {
        throw new ResourceDeletionRefusedError(
          `The bucket ${key.BucketName} in ${inAccount(key)} still has objects or incomplete multipart uploads, and Cloudflare deletes only an empty bucket. Delete its objects and abort its uploads, then try again.`,
          { cause: error },
        );
      }
      if (known?.code === "10034") {
        throw new ResourceDeletionRefusedError(
          `The bucket ${key.BucketName} in ${inAccount(key)} still has event notification rules, and Cloudflare doesn't delete a bucket that has them. Delete the rules, then try again.`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
  },

  rejectChange: refuseReplace(
    "Replacing this R2 bucket deletes it and creates it again. Cloudflare deletes only an empty bucket, so the replace fails while the bucket has objects or incomplete multipart uploads. Delete its objects and abort its uploads first.",
  ),

  deriveParams: () => ({ AccountId: accountId() }),
});

export type R2BucketInstance = InstanceType<typeof R2Bucket>;
