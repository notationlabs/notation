import { resource, ResourceNotFoundError } from "@notation/resource";
import { send, sendCreate } from "src/api/operation";
import { R2Bucket, type R2BucketInstance } from "./r2-bucket";
import * as api from "./r2-public-access.api";
import {
  r2PublicAccessItems,
  type R2PublicAccessCreateParams,
  type R2PublicAccessKey,
  type R2PublicAccessReadResult,
  type R2PublicAccessUpdateParams,
} from "./r2-public-access.schema";

export type R2PublicAccessSchema = {
  Key: R2PublicAccessKey;
  CreateParams: R2PublicAccessCreateParams;
  UpdateParams: R2PublicAccessUpdateParams;
  ReadResult: R2PublicAccessReadResult;
};

const r2PublicAccess = resource<R2PublicAccessSchema>({
  type: "cloudflare/r2/R2PublicAccess",
  provider: "@notation/cloudflare/resources",
  blocksDeleteOf: [R2Bucket.type],
});

export const R2PublicAccess = r2PublicAccess
  .defineSchema(r2PublicAccessItems)
  .defineOperations({
    create: async (params) => {
      await sendCreate(
        api.enablePublicAccess,
        api.createRequest(api.keyOf(params)),
      );
    },

    read: async (key) => {
      const output = await send(api.getPublicAccess, api.keyRequest(key));
      if (!output || !api.exists(output))
        throw new ResourceNotFoundError("R2PublicAccess was not found");
      return { ...key, ...api.readParams(output) };
    },

    delete: async (key) => {
      await send(api.disablePublicAccess, api.deleteRequest(key));
    },
  })
  .requireDependencies<{ r2Bucket: R2BucketInstance }>()
  .deriveParams(async ({ deps }) => ({
    AccountId: deps.r2Bucket.output.AccountId,
    BucketName: deps.r2Bucket.output.BucketName,
    Jurisdiction: deps.r2Bucket.output.Jurisdiction,
  }));

export type R2PublicAccessInstance = InstanceType<typeof R2PublicAccess>;
