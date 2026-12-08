import type { Jurisdiction } from "./jurisdiction";

/**
 * Returns the path values and the jurisdiction header that name a bucket in a
 * call of the R2 client.
 */
export const bucketRequest = (key: {
  AccountId: string;
  BucketName: string;
  Jurisdiction: Jurisdiction;
}) => ({
  account_id: key.AccountId,
  bucket_name: key.BucketName,
  "cf-r2-jurisdiction": key.Jurisdiction,
});
