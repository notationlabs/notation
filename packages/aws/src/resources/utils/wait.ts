import {
  ResourceOperationPendingError,
  waiting,
  type ResourceOperationContext,
} from "@notation/resource";

export { checkState, keepContext, waiting } from "@notation/resource";

/**
 * Like `waiting`, but waits longer after the first ten attempts. Use it for a
 * change that can take more than half an hour, because deploy gives up after
 * 30 attempts.
 */
export function waitingLong(
  reason: string,
  context: ResourceOperationContext | undefined,
  done: ResourceOperationContext = {},
): ResourceOperationPendingError {
  const error = waiting(reason, context, done);
  return Number(context?.waits ?? 0) < 10
    ? error
    : new ResourceOperationPendingError(error.message, {
        retryAfterMs: 180_000,
        callbackContext: error.callbackContext,
      });
}
