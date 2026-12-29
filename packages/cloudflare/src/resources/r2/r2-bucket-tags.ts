import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { PutBucketTagsInput } from "@notation/blueprints-cloudflare/r2";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { r2 } from "src/api/r2";
import { tagsSchema } from "src/resources/tags";
import { bucketLagError } from "./bucket-lag";
import { inBucketQueue } from "./bucket-queue";
import { R2Bucket, type R2BucketInstance } from "./r2-bucket";

type R2BucketTagsKey = {
  AccountId: string;
  BucketName: string;
};

type R2BucketTagsParams = { Tags: Record<string, string> };

export type R2BucketTagsSchema = {
  Key: R2BucketTagsKey;
  CreateParams: R2BucketTagsKey & R2BucketTagsParams;
  UpdateParams: R2BucketTagsParams;
  ReadResult: {};
};

export type R2BucketTagsDependencies = {
  bucket: R2BucketInstance;
};

const r2BucketTags = resource<R2BucketTagsSchema>({
  type: "cloudflare/r2/R2BucketTags",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // Cloudflare keeps the tags of a deleted bucket, and a new bucket with the
  // name gets them.
  blocksDeleteOf: [R2Bucket.type],
});

const r2BucketTagsSchema = r2BucketTags.defineSchema({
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
  /** All of the bucket's tags, 1 to 25 of them. Keys are case-sensitive. */
  Tags: {
    propertyType: "param",
    presence: "required",
    value: tagsSchema("An R2 bucket", "R2BucketTags"),
  },
} as const);

const tagsRequest = (key: R2BucketTagsKey) => ({
  account_id: key.AccountId,
  resource_id: key.BucketName,
});

const putRequest = (
  key: R2BucketTagsKey,
  { Tags }: R2BucketTagsParams,
): PutBucketTagsInput => ({ ...tagsRequest(key), tags: Tags });

// A bucket without tags, and a name without a bucket, have an empty record.
async function getTags(key: R2BucketTagsKey) {
  try {
    const { tags, etag } = await r2.getBucketTags(tagsRequest(key));
    return { tags, etag, isTagged: Object.keys(tags).length > 0 };
  } catch (error) {
    throw mapToStandardError(error);
  }
}

const alreadyTagged = (key: R2BucketTagsKey) =>
  `The bucket ${key.BucketName} in the Cloudflare account ${key.AccountId} already has tags. Cloudflare keeps the tags of a deleted bucket, so they can be from an earlier bucket with the name. Put all of the bucket's tags in one R2BucketTags. If you changed the id of the bucket's R2BucketTags, deploy without the resource, then add it with the new id and deploy again. If the tags were set outside notation, delete them and deploy again.`;

/**
 * The tags of an R2 bucket. An update replaces all of the bucket's tags, so
 * this resource manages all of them. Cloudflare names a tagged bucket without
 * its jurisdiction, and tags only a bucket in the `default` jurisdiction.
 *
 * Create fails when the bucket already has tags, so tags that were set
 * elsewhere aren't replaced, or deleted by a later destroy.
 *
 * Follows the blueprint `cloudflare/r2/bucket-tags` at version 1.0.0.
 */
export const R2BucketTags = r2BucketTagsSchema
  .defineOperations({
    // Check first, as the PUT replaces tags that exist. With the ETag of the
    // check, Cloudflare refuses the PUT when the tags changed in between. It
    // can still accept two PUTs that arrive at the same moment, so the queue
    // keeps apart two R2BucketTags for the bucket.
    create: async (params) => {
      const bucket = { ...params, Jurisdiction: "default" as const };
      await inBucketQueue(bucket, async () => {
        const { etag, isTagged } = await getTags(params);
        if (isTagged) throw new Error(alreadyTagged(params));
        try {
          await r2.putBucketTags({
            ...putRequest(params, params),
            "If-Match": etag,
          });
        } catch (error) {
          const known = matchError(error, r2.putBucketTags);
          if (known?.kind === "not found") {
            throw bucketLagError(params.BucketName, error);
          }
          // 1019: the tags changed after the check.
          if (known?.code === "1019") {
            throw new Error(alreadyTagged(params), { cause: error });
          }
          throw mapToStandardCreateError(error, { known });
        }
      });
    },

    read: async (key) => {
      const { tags, isTagged } = await getTags(key);
      if (!isTagged) {
        throw new ResourceNotFoundError("The R2 bucket has no tags");
      }
      return { ...key, Tags: tags };
    },

    update: async (key, _patch, params) => {
      try {
        await r2.putBucketTags(putRequest(key, params));
      } catch (error) {
        const known = matchError(error, r2.putBucketTags);
        if (known?.kind === "not found") {
          throw bucketLagError(key.BucketName, error);
        }
        throw mapToStandardError(error, { known });
      }
    },

    // Also succeeds when the tags or the bucket are gone.
    delete: async (key) => {
      try {
        await r2.deleteBucketTags(tagsRequest(key));
      } catch (error) {
        throw mapToStandardError(error);
      }
    },
  })
  .requireDependencies<R2BucketTagsDependencies>()
  .deriveParams(async ({ deps }) => {
    // Read from the config, as plan doesn't know the output of a new bucket.
    // Without the check, the call would tag a bucket in the default
    // jurisdiction that has the same name.
    const { Jurisdiction } = deps.bucket.config;
    if (Jurisdiction !== "default") {
      throw new Error(
        `${deps.bucket.id} is in the ${Jurisdiction} jurisdiction, and Cloudflare allows tags only for a bucket in the default jurisdiction. Remove the R2BucketTags resource.`,
      );
    }
    return {
      AccountId: deps.bucket.outputRef("AccountId"),
      BucketName: deps.bucket.outputRef("BucketName"),
    };
  });

export type R2BucketTagsInstance = InstanceType<typeof R2BucketTags>;
