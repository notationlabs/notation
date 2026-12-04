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
  type MessageAction,
} from "@notation/resource";
import {
  apiToken,
  isRateLimited,
  type CloudflareErrorItem,
} from "src/api/client";

const RATE_LIMIT_RETRY_MS = 5_000;

/**
 * Makes a call of a blueprint's client, such as `getBucket` from
 * `@notation/blueprints/cloudflare/r2/bucket`. When the call fails with one
 * of `errors`, it acts on the error with `actOnError` and the action for the
 * error's code or kind from `actions`. It throws every other error unchanged,
 * except that a `CloudflareError` is thrown as the cause of an error whose
 * message names the method, the path, the status and the code. A pending
 * error or a takeover of a `CloudflareError` has the same message.
 *
 * The result can be undefined only when an action is `"return undefined"`.
 *
 * It is only for the functions of `@notation/blueprints`. A call of the
 * client in `src/api/client` throws errors that `match` never finds in
 * `errors`, and a network failure of such a call doesn't count as a create
 * that may have made the resource.
 */
export function send<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
  actions?: NoInfer<ErrorActions<E, MessageAction>>,
): Promise<T>;
export function send<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
  actions: NoInfer<ErrorActions<E>>,
): Promise<T | undefined>;
export function send<T>(
  call: () => Promise<T>,
  errors: readonly BlueprintError[],
  actions?: ErrorActions<BlueprintError>,
): Promise<T | undefined> {
  return run(call, errors, actions, { create: false });
}

/**
 * `send` for a call that creates a resource. By default, an `already exists`
 * error takes over the existing resource. When the create may have made the
 * resource, it fails with `ResourceCreationUnknownError`, so that deploy looks
 * the resource up before it creates it again. When the blueprint gives the
 * error a `callMayHaveApplied`, that value decides whether the create may
 * have made the resource.
 *
 * Make the calls that follow the create, such as one that sets a setting of
 * the new resource, inside `afterCreate` from `@notation/resource`. A
 * `retry` error of such a call would otherwise tell deploy that the create
 * made nothing.
 */
export function sendCreate<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
  actions?: NoInfer<ErrorActions<E, MessageAction>>,
): Promise<T>;
export function sendCreate<T, E extends BlueprintError>(
  call: () => Promise<T>,
  errors: readonly E[],
  actions: NoInfer<ErrorActions<E>>,
): Promise<T | undefined>;
export function sendCreate<T>(
  call: () => Promise<T>,
  errors: readonly BlueprintError[],
  actions?: ErrorActions<BlueprintError>,
): Promise<T | undefined> {
  return run(call, errors, actions, { create: true });
}

async function run<T>(
  call: () => Promise<T>,
  errors: readonly BlueprintError[],
  actions: ErrorActions<BlueprintError> | undefined,
  options: { create: boolean },
): Promise<T | undefined> {
  // The transport reads the same variable. This check fails with a message
  // that says which token deploy needs.
  apiToken();
  try {
    return await call();
  } catch (error) {
    throwIfRateLimited(error);
    const known = match(errors, error);
    if (options.create && createMayHaveApplied(known, outcomeUnknown(error))) {
      throw new ResourceCreationUnknownError(
        `Cloudflare did not report whether the resource was created: ${describe(error)}`,
        { cause: error },
      );
    }
    if (!known) throw withContext(error);
    try {
      return actOnError(known, error, actions, {
        ...options,
        message: describe(error),
      });
    } catch (thrown) {
      throw thrown === error ? withContext(error) : thrown;
    }
  }
}

// The message of a CloudflareError is only Cloudflare's message, so the new
// error adds the method, the path, the status and the code.
function withContext(error: unknown): unknown {
  if (!(error instanceof CloudflareError)) return error;
  return new Error(describe(error), { cause: error });
}

function describe(error: unknown): string {
  if (error instanceof CloudflareError) {
    const code = error.code === undefined ? "" : ` and code ${error.code}`;
    return `Cloudflare API ${request(error)} failed with status ${error.status}${code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : String(error);
}

// The method and the path that the request was sent to, such as
// `GET /accounts/123/r2/buckets/photos`. The call's name has the method first.
function request(error: CloudflareError): string {
  return `${error.call.slice(0, error.call.indexOf(" "))} ${error.path}`;
}

// The transport waits and calls again after a 429, and throws the 429 after
// its last try. Deploy then waits and tries the operation again.
function throwIfRateLimited(error: unknown) {
  if (!(error instanceof CloudflareError)) return;
  if (error.status === 429 || isRateLimited(errorsOf(error.body))) {
    throw new ResourceOperationPendingError(
      `Cloudflare API ${request(error)} is rate limited`,
      { retryAfterMs: RATE_LIMIT_RETRY_MS, throttled: true, cause: error },
    );
  }
}

// The body of a CloudflareError is the response as Cloudflare sent it. It is
// usually an envelope with `errors`, but it isn't typed, so each level is
// checked before it is read.
function errorsOf(body: unknown): CloudflareErrorItem[] {
  if (typeof body !== "object" || body === null) return [];
  const { errors } = body as { errors?: unknown };
  if (!Array.isArray(errors)) return [];
  return errors.filter(
    (entry): entry is CloudflareErrorItem =>
      typeof entry === "object" &&
      entry !== null &&
      typeof entry.message === "string",
  );
}

// A CloudflareNetworkError, which includes a CloudflareTimeoutError, is a
// request that failed before Cloudflare answered. It may have reached
// Cloudflare.
function outcomeUnknown(error: unknown): boolean {
  if (error instanceof CloudflareError) return error.status >= 500;
  return error instanceof CloudflareNetworkError;
}
