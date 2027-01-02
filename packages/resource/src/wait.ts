import {
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "./resource-operation";

/**
 * Returns the error that makes deploy wait, and then call the same operation
 * again. Each wait is longer than the one before, up to a minute.
 *
 * The next attempt gets `done` in its context, with what this attempt did.
 */
export function waiting(
  reason: string,
  context: ResourceOperationContext | undefined,
  done: ResourceOperationContext = {},
): ResourceOperationPendingError {
  const waits = typeof context?.waits === "number" ? context.waits : 0;
  return new ResourceOperationPendingError(`Waiting for ${reason}`, {
    retryAfterMs: Math.min(2_000 * 2 ** waits, 60_000),
    callbackContext: { ...context, ...done, waits: waits + 1 },
  });
}

/**
 * Checks the state of a resource after a change. Throws the error that makes
 * deploy wait while the state is in `changing`, and an error that stops deploy
 * if the state is in `failed`.
 */
export function checkState(
  resource: string,
  state: string | undefined,
  { changing, failed }: { changing: string[]; failed: string[] },
  context: ResourceOperationContext | undefined,
): void {
  if (state === undefined) return;
  if (failed.includes(state)) {
    throw new Error(
      `The service reports the state ${state} for ${resource}. Check the resource with the service before you deploy again.`,
    );
  }
  if (changing.includes(state)) {
    throw waiting(`${resource}, which is ${state}`, context);
  }
}

/**
 * Runs an attempt of an operation that can wait. If the attempt has to be made
 * again without a context of its own, such as after a rate limit, the next
 * attempt gets the `context` of this one. Otherwise it would forget the calls
 * that an earlier attempt made, and make them again.
 */
export async function keepContext<T>(
  context: ResourceOperationContext | undefined,
  attempt: () => Promise<T>,
): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (
      !context ||
      !ResourceOperationPendingError.is(error) ||
      error.callbackContext
    ) {
      throw error;
    }
    throw new ResourceOperationPendingError(error.message, {
      cause: error.cause,
      retryAfterMs: error.retryAfterMs,
      throttled: error.throttled,
      advice: error.advice,
      callbackContext: context,
    });
  }
}
