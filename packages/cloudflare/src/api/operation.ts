import {
  definedStrings,
  findOperationError,
  handleOperationError,
  matchesText,
  type ActionValue,
  type OperationError as GenericOperationError,
  type TextMatcher,
} from "@notation/resource";
import {
  CloudflareApiError,
  cloudflare,
  cloudflareCreate,
  type CloudflareErrorItem,
} from "src/api/client";

export { accountId } from "src/api/client";

/**
 * A rule that identifies an error in a failed response. Every constraint
 * that the matcher has must match.
 */
export type ErrorMatcher = {
  readonly code?: number;
  readonly status?: number;
  readonly message?: TextMatcher;
};

export type OperationError = GenericOperationError<ErrorMatcher>;

export type Method = "GET" | "PUT" | "POST" | "PATCH" | "DELETE";

/** A Cloudflare API call, as the drafts of @notation/codegen write it. */
export type Operation = {
  readonly name: string;
  readonly method: Method;
  readonly path: (input: any) => string;
  readonly headers?: (input: any) => Record<string, unknown>;
  readonly body?: (input: any) => unknown;

  /** Type-level only: the type of the operation's result. */
  readonly result?: unknown;
  readonly errors: readonly OperationError[];
};

type ResultOf<O extends Operation> = O extends { readonly result: infer R }
  ? R
  : unknown;

/**
 * Calls the operation with the package's client, which handles rate limits,
 * timeouts and network failures. A failed response that matches one of the
 * operation's errors gets that error's action.
 */
export async function send<O extends Operation>(
  operation: O,
  input: Parameters<O["path"]>[0],
): Promise<ResultOf<O> | ActionValue<O["errors"]>> {
  try {
    return await cloudflare<ResultOf<O>>(
      operation.method,
      operation.path(input),
      operation.body?.(input) as object | undefined,
      definedStrings(operation.headers?.(input) ?? {}),
    );
  } catch (error) {
    if (!(error instanceof CloudflareApiError)) throw error;
    return handleOperationError(
      matchError(operation.errors, error),
      error,
      error.status >= 500,
    ) as ActionValue<O["errors"]>;
  }
}

/**
 * Sends a create. A failure that may have taken effect fails with
 * `ResourceCreationUnknownError`, so that deploy checks whether the resource
 * exists before it creates it again.
 */
export function sendCreate<O extends Operation>(
  operation: O,
  input: Parameters<O["path"]>[0],
): Promise<unknown> {
  return cloudflareCreate(() => send(operation, input))();
}

/**
 * Returns the operation's error that matches one of the response's errors.
 * A response without errors is matched as one error with no code.
 */
export function matchError(
  errors: readonly OperationError[],
  error: CloudflareApiError,
): OperationError | undefined {
  const items: CloudflareErrorItem[] =
    error.errors.length > 0
      ? error.errors
      : [{ code: undefined, message: `HTTP ${error.status}` }];

  return findOperationError(errors, (matcher) =>
    items.some(
      (item) =>
        (matcher.code === undefined || matcher.code === item.code) &&
        (matcher.status === undefined || matcher.status === error.status) &&
        (matcher.message === undefined ||
          matchesText(matcher.message, item.message)),
    ),
  );
}
