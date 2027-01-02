import { createRequire } from "node:module";
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { region } from "./e2e";

// The client of the blueprints has no calls for objects, so this is the SDK's.
const require = createRequire(import.meta.url);
const { S3 } = createRequire(require.resolve("@notation/blueprints-aws-s3"))(
  "@aws-sdk/client-s3",
);
const s3 = new S3({ region });

/**
 * A bucket for the logs of AWS services. CreateDelivery writes empty objects to
 * the bucket, and `Bucket` doesn't delete a bucket that has any.
 */
export const TestLogBucket = resource<{
  Key: { Bucket: string };
  CreateParams: { Bucket: string };
  UpdateParams: {};
  ReadResult: { Arn: string };
}>({
  type: "aws/s3/TestLogBucket",
  provider: "@notation/aws/resources",
  deletes: "logs",
})
  .defineSchema({
    Bucket: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.string(),
    },
    Arn: {
      propertyType: "computed",
      presence: "required",
      value: v.string(),
    },
  } as const)
  .defineOperations({
    // S3 refuses a name that is taken, also by this account.
    create: async ({ Bucket }) => {
      await s3.createBucket({
        Bucket,
        CreateBucketConfiguration: { LocationConstraint: region },
      });
    },
    read: async ({ Bucket }) => {
      await unlessMissing(s3.headBucket({ Bucket }), () => {
        throw new ResourceNotFoundError("The bucket was not found");
      });
      return { Bucket, Arn: `arn:aws:s3:::${Bucket}` };
    },
    delete: async ({ Bucket }) => {
      const listed = await unlessMissing<{ Contents?: { Key: string }[] }>(
        s3.listObjectsV2({ Bucket, Prefix: "AWSLogs/" }),
        () => undefined,
      );
      if (!listed) return;
      for (const { Key } of listed.Contents ?? []) {
        await s3.deleteObject({ Bucket, Key });
      }
      await s3.deleteBucket({ Bucket });
    },
  });

async function unlessMissing<T>(
  call: Promise<T>,
  otherwise: () => undefined,
): Promise<T | undefined> {
  try {
    return await call;
  } catch (error) {
    if (["NotFound", "NoSuchBucket"].includes((error as Error).name)) {
      return otherwise();
    }
    throw error;
  }
}
