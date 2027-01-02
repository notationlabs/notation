import { errorMetadata, type ErrorMetadata } from "@notation/blueprints-core";
import {
  ResourceOperationPendingError,
  type ResourceCreationUnknownError,
} from "./resource-operation";
import {
  createdError,
  standardCreateError,
  standardError,
  type StandardErrorOptions,
} from "./standard-errors";

const RATE_LIMIT_RETRY_MS = 5_000;

// The clients of AWS and Cloudflare don't set these, so their provider packages
// have mappers of their own.
type ClientMetadata = ErrorMetadata & {
  readonly notSent?: true;
  readonly rateLimited?: true;
  readonly retryAfterMs?: number;
};

/**
 * Returns the error to throw for an error of a provider's Blueprints client
 * that the resource doesn't handle itself. A rate limit or a `retry` error maps
 * to `ResourceOperationPendingError`, so that deploy tries the operation again.
 * Every other error is returned unchanged.
 */
export function mapToStandardError(
  error: unknown,
  options: StandardErrorOptions = {},
): unknown {
  return rateLimitError(error) ?? standardError(error, options);
}

/**
 * Returns the error to throw for an error of the call that creates a resource.
 * It is `ResourceCreationUnknownError` when the create may have made the
 * resource, `ResourceAlreadyExistsError` for an `already exists` error, and
 * what {@link mapToStandardError} returns in every other case.
 */
export function mapToStandardCreateError(
  error: unknown,
  options: StandardErrorOptions = {},
): unknown {
  return (
    rateLimitError(error) ??
    standardCreateError(error, {
      ...options,
      outcomeUnknown: outcomeUnknown(error),
    })
  );
}

/**
 * Returns `ResourceCreationUnknownError` for an error of a call that a create
 * makes after the resource exists, so that deploy reads the resource and
 * updates it to match the config.
 */
export function mapToCreatedError(
  error: unknown,
): ResourceCreationUnknownError {
  return createdError(error);
}

// A provider refuses a rate-limited call before it runs it, so a create that
// was limited made nothing.
function rateLimitError(
  error: unknown,
): ResourceOperationPendingError | undefined {
  const metadata: ClientMetadata | undefined = errorMetadata(error);
  if (!metadata?.rateLimited) return undefined;
  return new ResourceOperationPendingError(
    error instanceof Error ? error.message : String(error),
    {
      retryAfterMs: metadata.retryAfterMs ?? RATE_LIMIT_RETRY_MS,
      throttled: true,
      cause: error,
    },
  );
}

function outcomeUnknown(error: unknown): boolean {
  const metadata: ClientMetadata | undefined = errorMetadata(error);
  if (!metadata || metadata.notSent) return false;
  const { status } = metadata;
  // A GraphQL API can answer 200 with both an error and a change that it made.
  return status === undefined || status < 400 || status >= 500;
}
