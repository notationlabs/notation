import { errorMetadata } from "@notation/blueprints-core";
import {
  CloudflareError,
  CloudflareInvalidInputError,
  CloudflarePermissionError,
} from "@notation/blueprints-cloudflare";
import {
  createdError,
  ResourceOperationPendingError,
  standardCreateError,
  standardError,
  type StandardErrorOptions,
} from "@notation/resource";
import { isRateLimited, type CloudflareErrorItem } from "src/api/client";

const RATE_LIMIT_RETRY_MS = 5_000;

/**
 * Throws the error that deploy expects for an error of a Cloudflare call that
 * the resource doesn't handle itself. A rate limit or a `retry` error becomes
 * `ResourceOperationPendingError`, so that deploy tries the operation again.
 * Every other error is thrown unchanged.
 */
export function mapToStandardError(
  error: unknown,
  options: StandardErrorOptions = {},
): never {
  throwIfRateLimited(error);
  return standardError(error, options);
}

/**
 * Throws the error that deploy expects for an error of the Cloudflare call
 * that creates a resource: `ResourceCreationUnknownError` when the create may
 * have made the resource, such as after a network failure or a server error,
 * `ResourceAlreadyExistsError` for an `already exists` error, and what
 * {@link mapToStandardError} throws in every other case.
 */
export function mapToStandardCreateError(
  error: unknown,
  options: StandardErrorOptions = {},
): never {
  // Cloudflare refuses a rate-limited call before it runs it, so the create
  // made nothing.
  throwIfRateLimited(error);
  return standardCreateError(error, {
    ...options,
    outcomeUnknown: outcomeUnknown(error),
  });
}

/**
 * Throws `ResourceCreationUnknownError` for an error of a Cloudflare call that
 * a create makes after the resource exists, so that deploy reads the resource
 * and updates it to match the config.
 */
export function mapToCreatedError(error: unknown): never {
  return createdError(error);
}

// The client waits and calls again after a 429, and throws the 429 after its
// last try. Cloudflare also reports a rate limit with other statuses, even
// 200, so the body's errors are checked too.
function throwIfRateLimited(error: unknown) {
  if (!(error instanceof CloudflareError)) return;
  if (error.status === 429 || isRateLimited(errorsOf(error.body))) {
    throw new ResourceOperationPendingError(error.message, {
      retryAfterMs: RATE_LIMIT_RETRY_MS,
      throttled: true,
      cause: error,
    });
  }
}

// The body is the answer as Cloudflare sent it. It is usually an envelope with
// `errors`, but it isn't typed, so each level is checked before it is read.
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

// The metadata of a Blueprints client's error has no status when no answer
// arrived, such as after a network failure, a timeout or a cancelled call, and
// the request may have reached Cloudflare. A server error may have been sent
// after the change was made. The client throws an invalid input error and a
// permission error without a status before it sends the request, such as for
// an empty path value or a missing token, so neither can have made a change.
function outcomeUnknown(error: unknown): boolean {
  if (
    error instanceof CloudflareInvalidInputError ||
    error instanceof CloudflarePermissionError
  ) {
    return false;
  }
  const metadata = errorMetadata(error);
  if (!metadata) return false;
  return metadata.status === undefined || metadata.status >= 500;
}
