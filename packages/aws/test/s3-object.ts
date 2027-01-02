import { createRequire } from "node:module";
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { region } from "./e2e";

// The S3 client of Blueprints has no calls for objects, so this uses the SDK
// that it wraps.
const require = createRequire(import.meta.url);
const sdk = createRequire(require.resolve("@notation/blueprints-aws-s3"))(
  "@aws-sdk/client-s3",
);
const s3 = new sdk.S3({ region });

const param = {
  propertyType: "param",
  presence: "required",
  immutable: true,
  value: v.string(),
} as const;

/** An object in a bucket. This package has no resource for one. */
export const TestS3Object = resource<{
  Key: { Bucket: string; Key: string };
  CreateParams: { Bucket: string; Key: string; Body: string };
  UpdateParams: {};
  ReadResult: {};
}>({
  type: "aws/s3/TestS3Object",
  provider: "@notation/aws/resources/s3",
  deletes: false,
})
  .defineSchema({
    Bucket: { ...param, primaryKey: true },
    Key: { ...param, secondaryKey: true },
    Body: param,
  } as const)
  .defineOperations({
    create: async ({ Bucket, Key, Body }) => {
      await s3.putObject({ Bucket, Key, Body });
    },
    read: async ({ Bucket, Key }) => {
      try {
        await s3.headObject({ Bucket, Key });
      } catch (error) {
        const { name } = error as Error;
        if (!["NotFound", "NoSuchBucket"].includes(name)) throw error;
        throw new ResourceNotFoundError("The object was not found");
      }
      return { Bucket, Key };
    },
    delete: async ({ Bucket, Key }) => {
      await s3.deleteObject({ Bucket, Key });
    },
  });
