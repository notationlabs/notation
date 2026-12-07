import {
  AwsCancelledError,
  AwsError,
  AwsNetworkError,
} from "@notation/blueprints-aws-cloudwatch-logs";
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
 * errors of the Blueprints clients and of the AWS SDK's clients.
 */
export function awsCallMayHaveTakenEffect(error: unknown): boolean {
  if (error instanceof AwsNetworkError || error instanceof AwsCancelledError) {
    return true;
  }
  if (error instanceof AwsError) {
    return error.status !== undefined && error.status >= 500;
  }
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

/**
 * Throws the error that deploy expects for an error of an AWS call that the
 * resource doesn't handle itself. See `standardError` in
 * `@notation/resource`.
 */
export function mapToStandardError(
  error: unknown,
  options: StandardErrorOptions = {},
): never {
  return standardError(error, options);
}

/**
 * Throws the error that deploy expects for an error of the call that creates
 * a resource, with the create's outcome unknown when the call may have taken
 * effect. See `standardCreateError` in `@notation/resource`.
 */
export function mapToStandardCreateError(
  error: unknown,
  options: StandardErrorOptions = {},
): never {
  return standardCreateError(error, {
    ...options,
    outcomeUnknown: awsCallMayHaveTakenEffect(error),
  });
}

/**
 * Throws the error that deploy expects for an error of a call that a create
 * makes after the resource exists. See `createdError` in
 * `@notation/resource`.
 */
export function mapToCreatedError(error: unknown): never {
  return createdError(error);
}
