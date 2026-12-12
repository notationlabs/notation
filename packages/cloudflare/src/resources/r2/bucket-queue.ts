import type { Jurisdiction } from "./jurisdiction";

// The last change in the queue of each bucket that has one.
const queues = new Map<string, Promise<unknown>>();

/**
 * Runs `change` once the earlier changes of the same bucket have ended,
 * whether or not they failed. Deploy runs the operations of several resources
 * at once, so two that each read a list of the bucket and write it back would
 * otherwise overwrite each other. The queue covers only this process.
 */
export async function inBucketQueue<T>(
  bucket: {
    AccountId: string;
    BucketName: string;
    Jurisdiction: Jurisdiction;
  },
  change: () => Promise<T>,
): Promise<T> {
  const id = JSON.stringify([
    bucket.AccountId,
    bucket.Jurisdiction,
    bucket.BucketName,
  ]);
  const previous = queues.get(id) ?? Promise.resolve();
  const current = previous.then(change, change);
  queues.set(id, current);
  try {
    return await current;
  } finally {
    if (queues.get(id) === current) queues.delete(id);
  }
}
