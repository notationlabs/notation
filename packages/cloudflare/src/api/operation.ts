import {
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

/** Returns `?name=value` for the defined values, or an empty string. */
export function query(values: Record<string, unknown>): string {
  const search = new URLSearchParams(definedStrings(values)).toString();
  return search ? `?${search}` : "";
}

/**
 * Returns the value with every `null` inside it left out. Cloudflare returns
 * `null` for a member that has no value, and a resource leaves it out.
 */
export function withoutNulls<T>(value: T): WithoutNulls<T> {
  if (Array.isArray(value)) {
    return value.map(withoutNulls) as WithoutNulls<T>;
  }

  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, member]) => member !== null)
        .map(([name, member]) => [name, withoutNulls(member)]),
    ) as WithoutNulls<T>;
  }

  return value as WithoutNulls<T>;
}

export type WithoutNulls<T> = T extends (infer I)[]
  ? WithoutNulls<I>[]
  : T extends object
    ? { [K in keyof T]: WithoutNulls<Exclude<T[K], null>> }
    : T;

function definedStrings(values: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(values)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([name, value]) => [name, String(value)]),
  );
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
