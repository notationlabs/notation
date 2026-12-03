import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import {
  errors,
  getManagedDomain,
  putManagedDomain,
} from "@notation/blueprints/cloudflare/r2/bucket";
import { send, sendCreate } from "src/api/send";
import { jurisdictionSchema, type Jurisdiction } from "./jurisdiction";
import { R2Bucket, type R2BucketInstance } from "./r2-bucket";

type R2PublicAccessKey = {
  AccountId: string;
  BucketName: string;
  Jurisdiction: Jurisdiction;
};

export type R2PublicAccessSchema = {
  Key: R2PublicAccessKey;
  CreateParams: R2PublicAccessKey;
  UpdateParams: {};
  ReadResult: { Domain: string; Url: string };
};

export type R2PublicAccessDependencies = {
  bucket: R2BucketInstance;
};

const r2PublicAccess = resource<R2PublicAccessSchema>({
  type: "cloudflare/r2/R2PublicAccess",
  provider: "@notation/cloudflare/resources",
  // A bucket created again under the same name has public access off and a
  // new r2.dev domain.
  blocksDeleteOf: [R2Bucket.type],
});

const r2PublicAccessSchema = r2PublicAccess.defineSchema({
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
  /** The bucket's r2.dev domain, `pub-<bucket id>.r2.dev`. */
  Domain: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  /** `https://` and the domain. */
  Url: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

const bucketRequest = (key: R2PublicAccessKey) => ({
  account_id: key.AccountId,
  bucket_name: key.BucketName,
  "cf-r2-jurisdiction": key.Jurisdiction,
});

/** Returns `undefined` if the bucket doesn't exist. */
const getDomain = async (key: R2PublicAccessKey) =>
  (
    await send(
      () => getManagedDomain(bucketRequest(key)),
      errors.getManagedDomain,
      { "not found": { value: undefined } },
    )
  )?.result;

const outputs = (domain: string) => ({
  Domain: domain,
  Url: `https://${domain}`,
});

/**
 * Lets anyone read the bucket's objects through its r2.dev domain. Delete
 * turns the access off. Create fails when the access is already on, so
 * access turned on elsewhere is never turned off by notation. Cloudflare rate-limits the r2.dev domain and means it
 * for development. Public requests can take up to 60 seconds to start to
 * succeed after the create.
 *
 * Follows the blueprint `cloudflare/r2/bucket` at version 1.0.0.
 */
export const R2PublicAccess = r2PublicAccessSchema
  .defineOperations({
    // Check first, so access turned on elsewhere isn't taken as this
    // create's. Delete would turn it off. The check is outside
    // `sendCreate`: if it throws, nothing was written.
    create: async (params) => {
      const { AccountId, BucketName, Jurisdiction } = params;
      const bucket = `The bucket ${BucketName} in the ${Jurisdiction} jurisdiction of the Cloudflare account ${AccountId}`;
      const domain = await getDomain(params);
      if (!domain) throw new Error(`${bucket} doesn't exist.`);
      if (domain.enabled) {
        throw new Error(
          `${bucket} already has public access through ${domain.domain}. Turn it off in the dashboard and deploy again, or remove the R2PublicAccess resource.`,
        );
      }
      await sendCreate(
        () => putManagedDomain({ ...bucketRequest(params), enabled: true }),
        errors.putManagedDomain,
      );
    },

    read: async (key) => {
      const domain = await getDomain(key);
      if (!domain?.enabled) {
        throw new ResourceNotFoundError(
          "The bucket's r2.dev domain is not public",
        );
      }
      return { ...key, ...outputs(domain.domain) };
    },

    delete: async (key) => {
      await send(
        () => putManagedDomain({ ...bucketRequest(key), enabled: false }),
        errors.putManagedDomain,
        { "not found": { value: undefined } },
      );
    },
  })
  .requireDependencies<R2PublicAccessDependencies>()
  .deriveParams(async ({ deps }) => ({
    AccountId: deps.bucket.output.AccountId,
    BucketName: deps.bucket.output.BucketName,
    Jurisdiction: deps.bucket.output.Jurisdiction,
  }));

export type R2PublicAccessInstance = InstanceType<typeof R2PublicAccess>;
