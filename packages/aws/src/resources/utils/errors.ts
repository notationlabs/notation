import { errorMetadata } from "@notation/blueprints-core";
import {
  createdError,
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  standardCreateError,
  standardError,
  type StandardErrorOptions,
} from "@notation/resource";

const NETWORK_ERROR_CODES = new Set([
  "ECONNABORTED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
]);

/**
 * Returns true when an AWS call may have taken effect without a response
 * reaching the caller: the request timed out, the connection broke, the call
 * was cancelled, or the service answered with a server error. It reads the
 * errors of the Blueprints clients and of the AWS SDK's clients. A missing
 * region or missing credentials is thrown without metadata, so it is false.
 * A Blueprints client wraps every other SDK error without an answer as
 * `AwsNetworkError`, including one that the SDK throws before it sends the
 * request, such as a serialization or endpoint error, so such an error is
 * true even though the call made no change.
 */
export function awsCallMayHaveTakenEffect(error: unknown): boolean {
  // Each AWS service package has its own error classes, so the check reads
  // the metadata that they share. The metadata has no status when no answer
  // arrived.
  const metadata = errorMetadata(error);
  if (metadata) return metadata.status === undefined || metadata.status >= 500;
  if (typeof error !== "object" || error === null) return false;
  const { name, code, $metadata } = error as {
    name?: unknown;
    code?: unknown;
    $metadata?: { httpStatusCode?: number };
  };
  const status = $metadata?.httpStatusCode;
  if (status !== undefined) return status >= 500;
  return (
    name === "TimeoutError" ||
    (typeof code === "string" && NETWORK_ERROR_CODES.has(code))
  );
}

/**
 * Wraps an AWS `create` so that an error from a call that may have taken
 * effect is thrown as `ResourceCreationUnknownError`, and an error for which
 * `alreadyExists` returns true is thrown as `ResourceAlreadyExistsError`.
 */
export function awsCreate<Args extends unknown[], Result>(
  create: (...args: Args) => Promise<Result>,
  options: { alreadyExists?: (error: unknown) => boolean } = {},
): (...args: Args) => Promise<Result> {
  return async (...args) => {
    try {
      return await create(...args);
    } catch (error) {
      if (options.alreadyExists?.(error)) {
        throw new ResourceAlreadyExistsError(
          error instanceof Error ? error.message : String(error),
          { cause: error },
        );
      }
      if (!awsCallMayHaveTakenEffect(error)) throw error;
      throw new ResourceCreationUnknownError(
        `AWS did not report whether the resource was created: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  };
}

// The API Gateway blueprint calls this invalid input on CreateAuthorizer.
// Other operations can report the same conflict without a blueprint entry.
function retryConcurrentEdit(
  error: unknown,
  options: StandardErrorOptions,
): StandardErrorOptions {
  if (
    error instanceof Error &&
    error.message ===
      "Unable to complete operation due to concurrent modification. Please try again later."
  ) {
    const metadata = errorMetadata(error);
    if (
      metadata &&
      "service" in metadata &&
      metadata.service === "apigatewayv2" &&
      metadata.status === 409 &&
      metadata.code === "ConflictException"
    ) {
      return { known: { kind: "retry" } };
    }
  }
  return options;
}

/**
 * Returns the error to throw for an error of an AWS call that the resource
 * doesn't handle itself. See `standardError` in `@notation/resource`.
 */
export function mapToStandardError(
  error: unknown,
  options: StandardErrorOptions = {},
): unknown {
  return standardError(error, retryConcurrentEdit(error, options));
}

/**
 * Returns the error to throw for an error of the call that creates a
 * resource, with the create's outcome unknown when the call may have taken
 * effect. See `standardCreateError` in `@notation/resource`.
 */
export function mapToStandardCreateError(
  error: unknown,
  options: StandardErrorOptions = {},
): unknown {
  return standardCreateError(error, {
    ...retryConcurrentEdit(error, options),
    outcomeUnknown: awsCallMayHaveTakenEffect(error),
  });
}

/**
 * Returns the error to throw for an error of a call that a create makes after
 * the resource exists. See `createdError` in `@notation/resource`.
 */
export function mapToCreatedError(
  error: unknown,
): ResourceCreationUnknownError {
  return createdError(error);
}
