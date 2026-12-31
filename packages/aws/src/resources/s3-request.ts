import {
  errorMetadata,
  matchError,
  type ErrorEntry,
} from "@notation/blueprints-core";
import { getAwsAccountId } from "src/resources/context";

/** What each call on an existing bucket sends to name it. */
export type BucketTarget = { Bucket: string; ExpectedBucketOwner: string };

/**
 * Bucket names are shared by all AWS accounts. If a bucket is deleted, another
 * account can take its name. S3 refuses a call when the owner doesn't match.
 */
export async function bucketTarget(Bucket: string): Promise<BucketTarget> {
  return { Bucket, ExpectedBucketOwner: await getAwsAccountId() };
}

/**
 * Returns the blueprint error that an S3 error matched. S3 answers
 * `OperationAborted` when two writes to a bucket overlap. The blueprint
 * `aws/s3/bucket` says so for every setting, but not every setting's own
 * blueprint lists the error.
 */
export function s3Error(error: unknown): ErrorEntry | undefined {
  const known = matchError(error);
  if (known) return known;
  return errorMetadata(error)?.code === "OperationAborted"
    ? { kind: "retry", code: "OperationAborted" }
    : undefined;
}
