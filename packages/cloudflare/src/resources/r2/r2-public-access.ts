import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import {
  getManagedDomain,
  isNoSuchBucket,
  jurisdictionSchema,
  setManagedDomain,
  type Jurisdiction,
} from "src/api/r2";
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
  // A replace changes the bucket, so turning access on for the new bucket
  // doesn't touch the old one.
  replaceCreatesFirst: true,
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

const outputs = (domain: string) => ({
  Domain: domain,
  Url: `https://${domain}`,
});

/**
 * Lets anyone read the bucket's objects through its r2.dev domain. Delete
 * turns the access off. Cloudflare rate-limits the r2.dev domain and means it
 * for development. Public requests can take up to 60 seconds to start to
 * succeed after the create.
 *
 * Follows the blueprint `cloudflare/r2/bucket` at version 3.4.0.
 */
export const R2PublicAccess = r2PublicAccessSchema
  .defineOperations({
    // The PUT is idempotent, so a failed create is safe to retry.
    create: async (params) => {
      await setManagedDomain(
        params.AccountId,
        params.BucketName,
        params.Jurisdiction,
        true,
      );
    },

    read: async (key) => {
      const domain = await getManagedDomain(
        key.AccountId,
        key.BucketName,
        key.Jurisdiction,
      );
      if (!domain?.enabled) {
        throw new ResourceNotFoundError(
          "The bucket's r2.dev domain is not public",
        );
      }
      return { ...key, ...outputs(domain.domain) };
    },

    delete: async (key) => {
      try {
        await setManagedDomain(
          key.AccountId,
          key.BucketName,
          key.Jurisdiction,
          false,
        );
      } catch (error) {
        if (!isNoSuchBucket(error)) throw error;
      }
    },
  })
  .requireDependencies<R2PublicAccessDependencies>()
  .deriveParams(async ({ deps }) => ({
    AccountId: deps.bucket.output.AccountId,
    BucketName: deps.bucket.output.BucketName,
    Jurisdiction: deps.bucket.output.Jurisdiction,
  }));

export type R2PublicAccessInstance = InstanceType<typeof R2PublicAccess>;
