import { ResourceOperationPendingError } from "@notation/resource";

// Straight after a bucket is created, Cloudflare can answer reads of the
// bucket and of its subresources with 404 10006 "The specified bucket does
// not exist." The blueprint `cloudflare/r2/bucket` doesn't record this: the
// handling is based on live observations. In one probe of four, a bucket
// created again about 70 seconds after a delete of the same name read
// `GET bucket` 10006 at 2 seconds and `GET .../lifecycle` 10006 at 8 seconds,
// with successful reads in between and none after 10 seconds. An e2e run saw
// the GET of a lifecycle answer 10006 after a deploy created again a bucket
// that was deleted outside notation.
//
// So a create or an update of a resource that depends on the bucket takes a
// not found of the bucket as pending, which keeps a deploy that creates the
// bucket and then its rule, domain or public access from failing. A retry
// every 2 seconds, with the reconciler's default of 30 attempts, waits about
// a minute. After that the deploy fails.
const LAG_RETRY_MS = 2_000;

/**
 * Returns the error to throw when a create or an update finds that its bucket
 * doesn't exist: a pending error, so that deploy tries the operation again
 * until the reconciler's attempts run out. The error has no callback context,
 * as nothing was written, so a create still pending after its last attempt
 * fails rather than being reported as one that may have made the resource.
 * The operation must use this only when its writes so far haven't applied,
 * as the next attempt runs the whole operation again.
 */
export function bucketLagError(
  bucketName: string,
  cause: unknown,
): ResourceOperationPendingError {
  return new ResourceOperationPendingError(
    `Cloudflare answers that the bucket ${bucketName} doesn't exist, which it can for a few seconds after the bucket's create.`,
    { retryAfterMs: LAG_RETRY_MS, cause },
  );
}
