import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { r2 } from "src/api/r2";
import { bucketLagError } from "./bucket-lag";
import { inBucketQueue } from "./bucket-queue";
import { bucketRequest } from "./bucket-request";
import { jurisdictionSchema, type Jurisdiction } from "./jurisdiction";
import { R2Bucket, type R2BucketInstance } from "./r2-bucket";

type R2LocalUploadsKey = {
  AccountId: string;
  BucketName: string;
  Jurisdiction: Jurisdiction;
};

export type R2LocalUploadsSchema = {
  Key: R2LocalUploadsKey;
  CreateParams: R2LocalUploadsKey;
  UpdateParams: {};
  ReadResult: {};
};

export type R2LocalUploadsDependencies = {
  bucket: R2BucketInstance;
};

const r2LocalUploads = resource<R2LocalUploadsSchema>({
  type: "cloudflare/r2/R2LocalUploads",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // A bucket created again under the same name has local uploads off.
  blocksDeleteOf: [R2Bucket.type],
});

const r2LocalUploadsSchema = r2LocalUploads.defineSchema({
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
} as const);

async function isOn(key: R2LocalUploadsKey): Promise<boolean> {
  try {
    return (await r2.getLocalUploads(bucketRequest(key))).enabled;
  } catch (error) {
    const known = matchError(error, r2.getLocalUploads);
    if (known?.kind === "not found") {
      throw bucketLagError(key.BucketName, error);
    }
    throw mapToStandardError(error, { known });
  }
}

/**
 * Turns on local uploads for an R2 bucket: Cloudflare writes an upload from
 * another region near the client, and copies it to the bucket afterwards.
 * Delete turns them off. Cloudflare allows them only for a bucket in the
 * `default` jurisdiction.
 *
 * Create fails when local uploads are already on, so a setting that was
 * turned on elsewhere isn't turned off by a later destroy.
 *
 * Follows the blueprint `cloudflare/r2/local-uploads` at version 1.0.0.
 */
export const R2LocalUploads = r2LocalUploadsSchema
  .defineOperations({
    // Check first, as the PUT also succeeds when local uploads are on. The
    // queue makes the check of a second R2LocalUploads for the bucket see the
    // first one's change. A not found of the bucket, from the check or the
    // PUT, wrote nothing, so the attempt after it checks again.
    create: async (params) => {
      await inBucketQueue(params, async () => {
        if (await isOn(params)) {
          throw new Error(
            `The bucket ${params.BucketName} in the Cloudflare account ${params.AccountId} already has local uploads on. If you changed the id of the bucket's R2LocalUploads, deploy without the resource, then add it with the new id and deploy again. If local uploads were turned on outside notation, turn them off in the bucket's settings and deploy again, or remove the R2LocalUploads resource.`,
          );
        }
        try {
          await r2.putLocalUploads({ ...bucketRequest(params), enabled: true });
        } catch (error) {
          const known = matchError(error, r2.putLocalUploads);
          if (known?.kind === "not found") {
            throw bucketLagError(params.BucketName, error);
          }
          throw mapToStandardCreateError(error, { known });
        }
      });
    },

    read: async (key) => {
      try {
        const { enabled } = await r2.getLocalUploads(bucketRequest(key));
        if (enabled) return { ...key };
      } catch (error) {
        const known = matchError(error, r2.getLocalUploads);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      throw new ResourceNotFoundError("The bucket's local uploads are off");
    },

    delete: async (key) => {
      try {
        await r2.putLocalUploads({ ...bucketRequest(key), enabled: false });
      } catch (error) {
        const known = matchError(error, r2.putLocalUploads);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<R2LocalUploadsDependencies>()
  .deriveParams(async ({ deps }) => {
    // Read from the config, as plan doesn't know the output of a new bucket.
    // The check then fails before deploy creates the bucket.
    const { Jurisdiction } = deps.bucket.config;
    if (Jurisdiction !== "default") {
      throw new Error(
        `${deps.bucket.id} is in the ${Jurisdiction} jurisdiction, and Cloudflare allows local uploads only for a bucket in the default jurisdiction. Remove the R2LocalUploads resource.`,
      );
    }
    return {
      AccountId: deps.bucket.outputRef("AccountId"),
      BucketName: deps.bucket.outputRef("BucketName"),
      Jurisdiction: deps.bucket.outputRef("Jurisdiction"),
    };
  });

export type R2LocalUploadsInstance = InstanceType<typeof R2LocalUploads>;
