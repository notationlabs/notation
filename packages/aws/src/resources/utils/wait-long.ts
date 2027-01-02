import {
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { waiting } from "./wait";

/**
 * Like `waiting`, but waits longer after the first ten attempts, for a change
 * that can take more than half an hour.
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
