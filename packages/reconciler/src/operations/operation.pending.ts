import {
  ResourceOperationPendingError,
  type DurableObject,
  type ResourceOperationContext,
} from "@notation/resource";
import { scrubError } from "@notation/utils";
import type { StepRunner } from "./operation.types";

export const DEFAULT_MAX_OPERATION_ATTEMPTS = 30;

/**
 * Thrown by `retryPending` when the last attempt is still pending. `pending`
 * is the error of that attempt.
 */
export class PendingAttemptsExhaustedError extends Error {
  constructor(
    readonly pending: ResourceOperationPendingError,
    readonly attempts: number,
  ) {
    super(`${pending.message} after ${attempts} attempts`, { cause: pending });
    this.name = "PendingAttemptsExhaustedError";
  }
}

/**
 * Runs `attempt` until it does not throw a `ResourceOperationPendingError`,
 * waiting `retryAfterMs` between attempts and passing each attempt the
 * callback context of the one before. `attempt` must put its attempt number
 * in its step keys.
 */
export async function* retryPending<T>(
  step: StepRunner,
  key: string,
  attempt: (
    n: number,
    context?: ResourceOperationContext,
  ) => AsyncGenerator<unknown, T, unknown>,
  maxAttempts = DEFAULT_MAX_OPERATION_ATTEMPTS,
): AsyncGenerator<unknown, T, unknown> {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError("maxOperationAttempts must be a positive integer");
  }

  let context: ResourceOperationContext | undefined;

  for (let n = 0; ; n += 1) {
    try {
      return yield* attempt(n, context);
    } catch (error) {
      if (!ResourceOperationPendingError.is(error)) throw error;
      if (n + 1 >= maxAttempts) {
        throw new PendingAttemptsExhaustedError(error, maxAttempts);
      }
      context = error.callbackContext;
      yield* step.delay(`${key}:retry-delay:${n}`, error.retryAfterMs);
    }
  }
}

/**
 * Retries a pending operation, running each attempt as a `step.run`. An
 * error has the secret values of the process removed before the step records
 * it, as a provider can echo a value back in an error.
 */
export function runPendingOperation(
  step: StepRunner,
  key: string,
  operation: (
    context?: ResourceOperationContext,
  ) => Promise<DurableObject | void>,
  maxAttempts = DEFAULT_MAX_OPERATION_ATTEMPTS,
): AsyncGenerator<unknown, DurableObject | void, unknown> {
  return retryPending(
    step,
    key,
    (n, context) =>
      step.run(`${key}:attempt:${n}`, () =>
        operation(context).catch((error: unknown) => {
          throw scrubError(error);
        }),
      ),
    maxAttempts,
  );
}
