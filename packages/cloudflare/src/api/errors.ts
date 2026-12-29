import { errorMetadata } from "@notation/blueprints-core";
import {
  CloudflareError,
  CloudflareInvalidInputError,
  CloudflarePermissionError,
} from "@notation/blueprints-cloudflare";
import {
  createdError,
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
  standardCreateError,
  standardError,
  type StandardErrorOptions,
} from "@notation/resource";
import {
  CloudflareApiError,
  CloudflareApiNetworkError,
  isRateLimited,
  type CloudflareErrorItem,
} from "src/api/client";

const RATE_LIMIT_RETRY_MS = 5_000;

/**
 * Returns the error to throw for an error of a Cloudflare call that the
 * resource doesn't handle itself. A rate limit or a `retry` error maps to
 * `ResourceOperationPendingError`, so that deploy tries the operation again.
 * Every other error is returned unchanged.
 */
export function mapToStandardError(
  error: unknown,
  options: StandardErrorOptions = {},
): unknown {
  return rateLimitError(error) ?? standardError(error, options);
}

/**
 * Returns the error to throw for an error of the Cloudflare call that creates
 * a resource: `ResourceCreationUnknownError` when the create may have made
 * the resource, such as after a network failure or a server error,
 * `ResourceAlreadyExistsError` for an `already exists` error, and what
 * {@link mapToStandardError} returns in every other case.
 */
export function mapToStandardCreateError(
  error: unknown,
  options: StandardErrorOptions = {},
): unknown {
  // Cloudflare refuses a rate-limited call before it runs it, so the create
  // made nothing.
  return (
    rateLimitError(error) ??
    standardCreateError(error, {
      ...options,
      outcomeUnknown: outcomeUnknown(error),
    })
  );
}

/**
 * Returns `ResourceCreationUnknownError` for an error of a Cloudflare call
 * that a create makes after the resource exists, so that deploy reads the
 * resource and updates it to match the config.
 */
export function mapToCreatedError(
  error: unknown,
): ResourceCreationUnknownError {
  return createdError(error);
}

// The client waits and calls again after a 429, and throws the 429 after its
// last try. Cloudflare also reports a rate limit with other statuses, even
// 200, so the body's errors are checked too.
function rateLimitError(
  error: unknown,
): ResourceOperationPendingError | undefined {
  if (!(error instanceof CloudflareError)) return undefined;
  if (error.status === 429 || isRateLimited(errorsOf(error.body))) {
    return new ResourceOperationPendingError(error.message, {
      retryAfterMs: RATE_LIMIT_RETRY_MS,
      throttled: true,
      cause: error,
    });
  }
  return undefined;
}

// The body is the answer as Cloudflare sent it. It is usually an envelope with
// `errors`, but it isn't typed, so each level is checked before it is read.
export function errorsOf(body: unknown): CloudflareErrorItem[] {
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
  if (error instanceof CloudflareApiNetworkError) return true;
  if (error instanceof CloudflareApiError) return error.status >= 500;
  const metadata = errorMetadata(error);
  if (!metadata) return false;
  return metadata.status === undefined || metadata.status >= 500;
}
