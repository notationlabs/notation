import {
  ResourceOperationPendingError,
  ResourceNotFoundError,
  type DurableObject,
  type ResourceOperationContext,
} from "@notation/resource";
import { scrubError } from "@notation/utils";
import {
  operationScrubber,
  type OperationEventParams,
  type StepRunner,
} from "./operation.types";
import { eventContext, type OperationName } from "../events";

export function reportWait(
  params: OperationEventParams,
  operation: OperationName,
) {
  return (error: ResourceOperationPendingError, attempt: number) => {
    const scrub = operationScrubber(params);
    const cause =
      error.cause instanceof Error
        ? error.cause.message
        : typeof error.cause === "string"
          ? error.cause
          : undefined;
    return params.emit({
      ...eventContext(params.resource.group),
      level: "info",
      event: "reconciler.operation.waiting",
      resourceId: params.resource.id,
      resourceType: params.resource.type,
      operation,
      attempt,
      message:
        operation === "read" && ResourceNotFoundError.is(error.cause)
          ? "Waiting for the provider to find the new resource"
          : scrub(error.message),
      ...(cause ? { cause: scrub(cause) } : {}),
      ...(error.advice ? { advice: scrub(error.advice) } : {}),
    });
  };
}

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
    super(gaveUp(pending.message, attempts), { cause: pending });
    this.name = "PendingAttemptsExhaustedError";
  }
}

function gaveUp(message: string, attempts: number): string {
  const after = `after ${attempts} attempt${attempts === 1 ? "" : "s"}`;
  if (/^Waiting /.test(message)) {
    return `Gave up w${message.slice(1)} ${after}`;
  }
  return message.endsWith(".")
    ? `${message} Gave up ${after}.`
    : `${message} ${after}`;
}

/**
 * Sets on a pending error the credential versions that its attempt sent, if
 * the attempt applied its call. An attempt applied its call when its error
 * has a callback context. The attempts after it receive that context and may
 * only check on the call, so they do not send the versions that they hold.
 *
 * The attempt's step records the versions with the error. A redelivery can
 * rotate a credential again, and then replays the attempt from the journal
 * with other versions than the attempt sent. See `appliedSentVersions`.
 */
export function markSentVersions(
  error: unknown,
  sent: Record<string, string>,
): unknown {
  if (
    ResourceOperationPendingError.is(error) &&
    error.callbackContext !== undefined
  ) {
    (error as { sentVersions?: Record<string, string> }).sentVersions = sent;
  }
  return error;
}

/**
 * Returns a tracker of the versions that an operation's attempts sent: those
 * of the first attempt that applied its call, or else those of the attempt
 * that finished. Pass `pending` to `retryPending` as its `onPending`.
 */
export function appliedSentVersions() {
  let applied: Record<string, string> | undefined;
  return {
    pending(error: ResourceOperationPendingError): void {
      applied ??= (error as { sentVersions?: Record<string, string> })
        .sentVersions;
    },
    /**
     * Returns the versions of the first attempt that applied its call, or
     * else `finished`, the versions that the last attempt returned if its
     * step recorded them.
     */
    sent(
      finished: Record<string, string> | undefined,
    ): Record<string, string> | undefined {
      return applied ?? finished;
    },
  };
}

/**
 * Runs `attempt` until it does not throw a `ResourceOperationPendingError`,
 * waiting `retryAfterMs` between attempts and passing each attempt the
 * callback context of the one before. `attempt` must put its attempt number
 * in its step keys. `onPending` receives each pending error, in order, also
 * when the attempt's step replays it.
 */
export async function* retryPending<T>(
  step: StepRunner,
  key: string,
  attempt: (
    n: number,
    context?: ResourceOperationContext,
  ) => AsyncGenerator<unknown, T, unknown>,
  maxAttempts = DEFAULT_MAX_OPERATION_ATTEMPTS,
  onPending?: (error: ResourceOperationPendingError) => void,
  wait?: ReturnType<typeof reportWait>,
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
      onPending?.(error);
      if (n + 1 >= maxAttempts) {
        throw new PendingAttemptsExhaustedError(error, maxAttempts);
      }
      if (wait) yield* wait(error, n + 1);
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
  onPending?: (error: ResourceOperationPendingError) => void,
  wait?: ReturnType<typeof reportWait>,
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
    onPending,
    wait,
  );
}
