import { resource, ResourceNotFoundError } from "@notation/resource";
import { accountId, send, sendCreate } from "src/api/operation";
import * as api from "./r2-bucket.api";
import {
  r2BucketItems,
  type R2BucketCreateParams,
  type R2BucketKey,
  type R2BucketReadResult,
  type R2BucketUpdateParams,
} from "./r2-bucket.schema";

export type R2BucketSchema = {
  Key: R2BucketKey;
  CreateParams: R2BucketCreateParams;
  UpdateParams: R2BucketUpdateParams;
  ReadResult: R2BucketReadResult;
};

const r2Bucket = resource<R2BucketSchema>({
  type: "cloudflare/r2/R2Bucket",
  provider: "@notation/cloudflare/resources",
});

export const R2Bucket = r2Bucket.defineSchema(r2BucketItems).defineOperations({
  create: async (params) => {
    await sendCreate(api.createBucket, api.createRequest(params));
  },

  read: async (key) => {
    const output = await send(api.getBucket, api.keyRequest(key));
    if (!output) throw new ResourceNotFoundError("R2Bucket was not found");
    return { ...key, ...api.readParams(output) };
  },

  update: async (key, _patch, params) => {
    await send(api.patchBucket, api.updateRequest(key, params));
  },

  delete: async (key) => {
    await send(api.deleteBucket, api.keyRequest(key));
  },

  deriveParams: () => ({ AccountId: accountId() }),
});

export type R2BucketInstance = InstanceType<typeof R2Bucket>;
