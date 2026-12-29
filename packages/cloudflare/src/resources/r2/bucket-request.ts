import type {
  PutBucketCorsInput,
  PutBucketLifecycleInput,
  PutBucketLockInput,
} from "@notation/blueprints-cloudflare/r2";
import { cloudflare, CloudflareApiError, segment } from "src/api/client";
import { mapToStandardCreateError } from "src/api/errors";
import { bucketLagError } from "./bucket-lag";
import type { Jurisdiction } from "./jurisdiction";

/**
 * Returns the path values and the jurisdiction header that name a bucket in a
 * call of the R2 client.
 */
export const bucketRequest = (key: BucketKey) => ({
  account_id: key.AccountId,
  bucket_name: key.BucketName,
  "cf-r2-jurisdiction": key.Jurisdiction,
});

type BucketKey = {
  AccountId: string;
  BucketName: string;
  Jurisdiction: Jurisdiction;
};

type Settings = {
  lock: Pick<PutBucketLockInput, "rules">;
  cors: Pick<PutBucketCorsInput, "rules">;
  lifecycle: Pick<PutBucketLifecycleInput, "rules">;
  "local-uploads": { enabled: true };
  "domains/managed": { enabled: true };
};

// These PUTs depend on a previous GET. The generated client retries a 429
// inside PUT. Return it to the reconciler so it repeats the GET as well.
export async function putBucketSetting<S extends keyof Settings>(
  key: BucketKey,
  setting: S,
  body: Settings[S],
  operation: "create" | "update" | "delete",
): Promise<void> {
  const path = `/accounts/${segment(key.AccountId)}/r2/buckets/${segment(key.BucketName)}/${setting}`;
  try {
    await cloudflare("PUT", path, body, {
      "cf-r2-jurisdiction": key.Jurisdiction,
    });
  } catch (error) {
    if (
      error instanceof CloudflareApiError &&
      error.status === 404 &&
      error.hasCode(10006)
    ) {
      if (operation === "delete") return;
      throw bucketLagError(key.BucketName, error);
    }
    throw operation === "create" ? mapToStandardCreateError(error) : error;
  }
}
