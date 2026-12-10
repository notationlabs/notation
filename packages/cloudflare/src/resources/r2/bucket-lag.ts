import {
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";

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
// bucket and then its rule, domain or public access from failing. Each wait
// ends 20 seconds after the first not found, waiting 1, 2, 4 and then 8
// seconds between tries. After that the bucket is taken as missing.
const LAG_LIMIT_MS = 20_000;
const LAG_FIRST_RETRY_MS = 1_000;
const LAG_MAX_RETRY_MS = 8_000;

const LAG_SINCE = "LagSince";
const LAG_TRIES = "LagTries";

/**
 * Returns the error to throw when a create or an update finds that its bucket
 * doesn't exist: a pending error, so that deploy tries the operation again,
 * until 20 seconds after the first such answer, and then `undefined`, when
 * the bucket is taken as missing. The pending error records the wait in its
 * callback context, so the operation must pass on the context that it was
 * given. The operation must use this only when its writes so far haven't
 * applied, as the next attempt runs the whole operation again.
 */
export function bucketLagError(
  context: ResourceOperationContext | undefined,
  cause: unknown,
): ResourceOperationPendingError | undefined {
  const since = context?.[LAG_SINCE];
  const tries = context?.[LAG_TRIES];
  const lag =
    typeof since === "number" && typeof tries === "number"
      ? { since, tries }
      : { since: Date.now(), tries: 0 };
  const left = lag.since + LAG_LIMIT_MS - Date.now();
  if (left <= 0) return undefined;
  return new ResourceOperationPendingError(
    "Cloudflare answers that the bucket doesn't exist. It can answer this for a few seconds after the bucket's create, so deploy tries again.",
    {
      retryAfterMs: Math.min(
        LAG_FIRST_RETRY_MS * 2 ** lag.tries,
        LAG_MAX_RETRY_MS,
        left,
      ),
      callbackContext: { [LAG_SINCE]: lag.since, [LAG_TRIES]: lag.tries + 1 },
      cause,
    },
  );
}
