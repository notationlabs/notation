import { CloudflareError } from "@notation/blueprints-cloudflare";
import { ResourceOperationPendingError } from "@notation/resource";

const MISSING_QUEUE_RETRY_MS = 2_000;

/**
 * Returns a pending error when Cloudflare answered that the queue doesn't
 * exist, so that deploy tries the operation again. For a queue consumer,
 * Cloudflare can answer this for several seconds after it creates the queue.
 */
export function missingQueueError(error: unknown) {
  // `matchError` isn't enough here. The blueprints don't list this error for
  // each call that returns it.
  if (!(error instanceof CloudflareError && error.code === "11000")) return;
  return new ResourceOperationPendingError(error.message, {
    retryAfterMs: MISSING_QUEUE_RETRY_MS,
    advice: "Check that QueueId is the ID of a queue in this account.",
    cause: error,
  });
}
