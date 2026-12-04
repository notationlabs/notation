import * as v from "valibot";
import {
  everyValue,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import {
  createBucket,
  deleteBucket,
  errors,
  getBucket,
  updateBucket,
  type BucketLocation,
  type BucketStorageClass,
} from "@notation/blueprints/cloudflare/r2/bucket";
import { accountId } from "src/api/client";
import { send, sendCreate } from "src/api/send";
import { refuseReplace } from "src/resources/refuse-replace";
import { jurisdictionSchema, type Jurisdiction } from "./jurisdiction";

const REGIONS = everyValue<Exclude<BucketLocation, "auto">>()([
  "APAC",
  "EEUR",
  "ENAM",
  "WEUR",
  "WNAM",
  "OC",
]);

type Region = (typeof REGIONS)[number];
type LocationHint = Region | Lowercase<Region> | "auto";

// Cloudflare accepts each region in either case, and `auto` only in
// lowercase. `auto` lets Cloudflare choose, as leaving the hint out does. The
// client types the regions in uppercase, as Cloudflare returns them.
function locationOf(hint: string): BucketLocation | undefined {
  if (hint === "auto") return "auto";
  return REGIONS.find(
    (region) => hint === region || hint === region.toLowerCase(),
  );
}

const locationHintSchema = v.custom<LocationHint>(
  (value) => typeof value === "string" && locationOf(value) !== undefined,
  `Invalid location hint: expected one of ${REGIONS.join(", ")} in uppercase or lowercase, or auto`,
);

const storageClassSchema = v.picklist(
  everyValue<BucketStorageClass>()(["Standard", "InfrequentAccess"]),
);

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

const keyRequest = (key: R2BucketKey) => ({
  account_id: key.AccountId,
  bucket_name: key.BucketName,
  "cf-r2-jurisdiction": key.Jurisdiction,
});

const alreadyExists = (key: R2BucketKey) =>
  `A bucket named ${key.BucketName} already exists in ${inAccount(key)}. Give the bucket another name, or delete the existing bucket and deploy again.`;

const getBucketOrUndefined = (key: R2BucketKey) =>
  send(() => getBucket(keyRequest(key)), errors.getBucket, {
    "not found": "return undefined",
  });

/**
 * An R2 bucket. Create fails when a bucket with the name already exists in
 * the account and jurisdiction. Cloudflare blocks the name of a deleted
 * bucket for 60 seconds, and a create in that time is tried again. A bucket
 * created again with the name of a deleted bucket keeps the old bucket's
 * location. Cloudflare deletes only an empty bucket.
 *
 * Follows the blueprint `cloudflare/r2/bucket` at version 2.1.0.
 */
export const R2Bucket = r2BucketSchema.defineOperations({
  // Check first, so an existing bucket isn't taken as this create's. The
  // check is outside `sendCreate`: if it throws, nothing was created.
  create: async (params) => {
    if (await getBucketOrUndefined(params)) {
      throw new Error(alreadyExists(params));
    }
    await sendCreate(
      () =>
        createBucket({
          account_id: params.AccountId,
          "cf-r2-jurisdiction": params.Jurisdiction,
          name: params.BucketName,
          locationHint: params.LocationHint && locationOf(params.LocationHint),
          storageClass: params.StorageClass,
        }),
      errors.createBucket,
      { "already exists": { message: alreadyExists(params) } },
    );
  },

  read: async (key) => {
    const bucket = await getBucketOrUndefined(key);
    if (!bucket) {
      throw new ResourceNotFoundError("R2 bucket was not found");
    }
    return {
      AccountId: key.AccountId,
      BucketName: key.BucketName,
      Jurisdiction: key.Jurisdiction,
      StorageClass: bucket.result.storage_class,
    };
  },

  // StorageClass is the only param that an update can change, so the update
  // always sends the PATCH. Objects that the bucket has keep their storage
  // class.
  update: async (key, _patch, params) => {
    await send(
      () =>
        updateBucket({
          ...keyRequest(key),
          "cf-r2-storage-class": params.StorageClass,
        }),
      errors.updateBucket,
    );
  },

  // Cloudflare deletes only an empty bucket.
  delete: async (key) => {
    await send(() => deleteBucket(keyRequest(key)), errors.deleteBucket, {
      "not found": "return undefined",
      "10008": {
        message: `The bucket ${key.BucketName} in ${inAccount(key)} still has objects, and Cloudflare deletes only an empty bucket. Delete its objects, then try again.`,
      },
    });
  },

  rejectChange: refuseReplace(
    "Replacing this R2 bucket deletes it and creates it again. Cloudflare deletes only an empty bucket, so the replace fails while the bucket has objects. Delete its objects first.",
  ),

  deriveParams: () => ({ AccountId: accountId() }),
});

export type R2BucketInstance = InstanceType<typeof R2Bucket>;
