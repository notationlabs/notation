import { inChangeQueue } from "src/resources/change-queue";
import type { Jurisdiction } from "./jurisdiction";

/** Runs `change` once the earlier changes of the same bucket have ended. */
export function inBucketQueue<T>(
  bucket: {
    AccountId: string;
    BucketName: string;
    Jurisdiction: Jurisdiction;
  },
  change: () => Promise<T>,
): Promise<T> {
  const id = ["bucket", bucket.AccountId, bucket.Jurisdiction];
  return inChangeQueue(JSON.stringify([...id, bucket.BucketName]), change);
}
