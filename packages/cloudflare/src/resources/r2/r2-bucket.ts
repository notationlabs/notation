import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import {
  createBucket,
  deleteBucket,
  errors,
  getBucket,
  updateBucket,
  type CreateBucketInput,
} from "@notation/blueprints/cloudflare/r2/bucket";
import { accountId, send, sendCreate } from "src/api/send";
import { refuseReplace } from "src/resources/refuse-replace";
import { jurisdictionSchema, type Jurisdiction } from "./jurisdiction";

// Cloudflare also accepts "auto", which is the same as leaving the hint out.
const locationHintSchema = v.picklist([
  "apac",
  "eeur",
  "enam",
  "weur",
  "wnam",
  "oc",
] satisfies Lowercase<NonNullable<CreateBucketInput["locationHint"]>>[]);

const storageClassSchema = v.picklist([
  "Standard",
  "InfrequentAccess",
] satisfies CreateBucketInput["storageClass"][]);

type LocationHint = v.InferOutput<typeof locationHintSchema>;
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
   * 3 to 64 lowercase letters, digits and hyphens. The name can't start or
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
        /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/,
        "An R2 bucket name must be 3 to 64 lowercase letters, digits and hyphens, and can't start or end with a hyphen.",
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
   * Where Cloudflare places the bucket when it creates it. Cloudflare can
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
    "not found": { value: undefined },
  });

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
          // The client types the regions in uppercase, as the API returns
          // them. Create accepts them in either case.
          locationHint: params.LocationHint?.toUpperCase() as
            | Uppercase<LocationHint>
            | undefined,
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
      // Cloudflare can leave out the storage class. The default is Standard.
      StorageClass: bucket.result.storage_class ?? "Standard",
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
      "not found": { value: undefined },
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
