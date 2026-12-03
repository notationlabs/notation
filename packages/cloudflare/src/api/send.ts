import { match, type BlueprintError } from "@notation/blueprints";
import {
  CloudflareError,
  CloudflareNetworkError,
} from "@notation/blueprints/cloudflare/transport";
import {
  applyErrorAction,
  createMayHaveApplied,
  errorAction,
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
  type ActionValue,
  type ErrorActions,
  type OnlyErrorActions,
} from "@notation/resource";
import { apiToken, isRateLimited } from "src/api/client";

export { accountId } from "src/api/client";

const RATE_LIMIT_RETRY_MS = 5_000;

/**
 * Makes a call of a blueprint's client, such as `getBucket` from
 * `@notation/blueprints/cloudflare/r2/bucket`. When the call fails with one
 * of `errors`, it applies the action for the error's code or kind from
 * `actions`, or the default action of `errorAction`. It throws every other
 * error unchanged.
 */
export async function send<
  T,
  E extends BlueprintError,
  A extends ErrorActions<E> = {},
>(
  call: () => Promise<T>,
  errors: readonly E[],
  actions?: OnlyErrorActions<E, A>,
): Promise<T | ActionValue<A>> {
  // The transport reads the same variable. This check fails with a message
  // that says which token deploy needs.
  apiToken();
  try {
    return await call();
  } catch (error) {
    throwIfRateLimited(error);
    const known = match(errors, error);
    if (!known) throw error;
    return applyErrorAction(
      errorAction(known, actions ?? {}, "other"),
      error,
    ) as ActionValue<A>;
  }
}

/**
 * `send` for a call that creates a resource. An `already exists` error takes
 * over the existing resource by default. A create that may have made the
 * resource fails with `ResourceCreationUnknownError`, so that deploy looks
 * the resource up before it creates it again. `createMayHaveApplied` decides
 * it from the blueprint's `callMayHaveApplied` of the error, when the
 * blueprint gives one.
 */
export async function sendCreate<
  T,
  E extends BlueprintError,
  A extends ErrorActions<E> = {},
>(
  call: () => Promise<T>,
  errors: readonly E[],
  actions?: OnlyErrorActions<E, A>,
): Promise<T | ActionValue<A>> {
  apiToken();
  try {
    return await call();
  } catch (error) {
    throwIfRateLimited(error);
    const known = match(errors, error);
    if (createMayHaveApplied(known, outcomeUnknown(error))) {
      throw new ResourceCreationUnknownError(
        `Cloudflare did not report whether the resource was created: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!known) throw error;
    return applyErrorAction(
      errorAction(known, actions ?? {}, "create"),
      error,
    ) as ActionValue<A>;
  }
}

// The transport waits and calls again after a 429, and throws the 429 after
// its last try. Deploy then waits and tries the operation again.
function throwIfRateLimited(error: unknown) {
  if (!(error instanceof CloudflareError)) return;
  const { body } = error;
  const errors = typeof body === "object" && body !== null ? body.errors : [];
  if (error.status === 429 || isRateLimited(errors ?? [])) {
    throw new ResourceOperationPendingError(
      `Cloudflare API ${error.call} is rate limited`,
      { retryAfterMs: RATE_LIMIT_RETRY_MS, throttled: true, cause: error },
    );
  }
}

// A CloudflareNetworkError, which includes a CloudflareTimeoutError, is a
// request that failed before Cloudflare answered. It may have reached
// Cloudflare.
function outcomeUnknown(error: unknown): boolean {
  if (error instanceof CloudflareError) return error.status >= 500;
  return error instanceof CloudflareNetworkError;
}
