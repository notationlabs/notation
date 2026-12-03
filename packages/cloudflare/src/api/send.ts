import { match, type BlueprintError } from "@notation/blueprints";
import {
  CloudflareError,
  CloudflareNetworkError,
} from "@notation/blueprints/cloudflare/transport";
import {
  actOnError,
  createMayHaveApplied,
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
  type ErrorActions,
} from "@notation/resource";
import { apiToken, isRateLimited } from "src/api/client";

const RATE_LIMIT_RETRY_MS = 5_000;

/**
 * Makes a call of a blueprint's client, such as `getBucket` from
 * `@notation/blueprints/cloudflare/r2/bucket`. When the call fails with one
 * of `errors`, it acts on the error with `actOnError` and the action for the
 * error's code or kind from `actions`. It throws every other error unchanged.
 *
 * It is only for the functions of `@notation/blueprints`. A call of the
 * client in `src/api/client` throws errors that `match` never finds in
 * `errors`, and a network failure of such a call doesn't count as a create
 * that may have made the resource.
 */
export function send<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
): Promise<T>;
export function send<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
  actions: NoInfer<ErrorActions<E>>,
): Promise<T | undefined>;
export async function send<T>(
  call: () => Promise<T>,
  errors: readonly BlueprintError[],
  actions?: ErrorActions<BlueprintError>,
): Promise<T | undefined> {
  // The transport reads the same variable. This check fails with a message
  // that says which token deploy needs.
  apiToken();
  try {
    return await call();
  } catch (error) {
    throwIfRateLimited(error);
    const known = match(errors, error);
    if (!known) throw error;
    return actOnError(known, error, actions, false);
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
export function sendCreate<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
): Promise<T>;
export function sendCreate<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
  actions: NoInfer<ErrorActions<E>>,
): Promise<T | undefined>;
export async function sendCreate<T>(
  call: () => Promise<T>,
  errors: readonly BlueprintError[],
  actions?: ErrorActions<BlueprintError>,
): Promise<T | undefined> {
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
    return actOnError(known, error, actions, true);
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
