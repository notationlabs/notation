import { ResourceOperationPendingError } from "@notation/resource";
import {
  CloudflareApiError,
  cloudflare,
  cloudflareCreate,
} from "src/api/client";

export { accountId } from "src/api/client";

/** Exact text, or text that includes a substring or matches a regex. */
export type TextMatcher =
  string | { readonly includes?: string; readonly matches?: string };

/**
 * A rule that identifies an error in a failed response. Every constraint
 * that the matcher has must match.
 */
export type ErrorMatcher = {
  readonly code?: number;
  readonly status?: number;
  readonly message?: TextMatcher;
};

/**
 * What `send` does when a failed response matches the error:
 * - `"fail"` throws the `CloudflareApiError`.
 * - `{ message }` throws an error with this message.
 * - `{ value }` returns the value.
 * - `{ retryAfterSeconds }` throws `ResourceOperationPendingError`, so that
 *   deploy tries the operation again after that many seconds.
 */
export type ErrorAction =
  | "fail"
  | { readonly message: string }
  | { readonly value: unknown }
  | { readonly retryAfterSeconds: number };

export type OperationError = {
  readonly tag: string;

  /** Alternatives: the error matches if any matcher does. */
  readonly matchers: readonly ErrorMatcher[];
  readonly action: ErrorAction;

  /**
   * Set on a server error that the blueprint says can't have taken effect,
   * so that `send` applies the action to it.
   */
  readonly notApplied?: true;
};

export type Method = "GET" | "PUT" | "POST" | "PATCH" | "DELETE";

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

type ActionValue<O extends Operation> =
  O["errors"][number]["action"] extends infer A
    ? A extends { readonly value: infer V }
      ? V
      : never
    : never;

/**
 * Calls the operation with main's client, which handles rate limits,
 * timeouts and network failures. A failed response that matches one of the
 * operation's errors gets that error's action.
 */
export async function send<O extends Operation>(
  operation: O,
  input: Parameters<O["path"]>[0],
): Promise<ResultOf<O> | ActionValue<O>> {
  try {
    return await cloudflare<ResultOf<O>>(
      operation.method,
      operation.path(input),
      operation.body?.(input) as object | undefined,
      definedStrings(operation.headers?.(input) ?? {}),
    );
  } catch (error) {
    if (!(error instanceof CloudflareApiError)) throw error;
    const match = matchError(operation.errors, error);

    // A server error may have taken effect, so it isn't handled here unless
    // the blueprint says it can't have. `cloudflareCreate` needs to see it.
    if (error.status >= 500 && !match?.notApplied) throw error;
    if (!match) throw error;

    if (match.action === "fail") {
      if (match.notApplied) throw new Error(error.message, { cause: error });
      throw error;
    }
    if ("value" in match.action) return match.action.value as ActionValue<O>;
    if ("retryAfterSeconds" in match.action) {
      throw new ResourceOperationPendingError(error.message, {
        retryAfterMs: match.action.retryAfterSeconds * 1000,
        cause: error,
      });
    }
    throw new Error(match.action.message, { cause: error });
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
 * Returns the error whose matching matcher has the most constraints. A tie
 * goes to the error listed first.
 */
export function matchError(
  errors: readonly OperationError[],
  error: CloudflareApiError,
): OperationError | undefined {
  const items =
    error.errors.length > 0
      ? error.errors
      : [{ code: undefined, message: `HTTP ${error.status}` }];

  let best: { error: OperationError; specificity: number } | undefined;
  for (const candidate of errors) {
    for (const matcher of candidate.matchers) {
      const specificity = countConstraints(matcher);
      if (specificity === 0 || (best && specificity <= best.specificity)) {
        continue;
      }
      if (items.some((item) => matches(matcher, error.status, item))) {
        best = { error: candidate, specificity };
      }
    }
  }

  return best?.error;
}

function matches(
  matcher: ErrorMatcher,
  status: number,
  item: { code?: number; message: string },
): boolean {
  if (matcher.code !== undefined && matcher.code !== item.code) return false;
  if (matcher.status !== undefined && matcher.status !== status) return false;
  if (matcher.message !== undefined) {
    return matchesText(matcher.message, item.message);
  }
  return true;
}

function matchesText(matcher: TextMatcher, text: string): boolean {
  if (typeof matcher === "string") return matcher === text;
  if (matcher.includes === undefined && matcher.matches === undefined) {
    return false;
  }
  if (matcher.includes !== undefined && !text.includes(matcher.includes)) {
    return false;
  }
  if (
    matcher.matches !== undefined &&
    !new RegExp(matcher.matches).test(text)
  ) {
    return false;
  }
  return true;
}

function countConstraints(matcher: ErrorMatcher): number {
  return (
    (matcher.code !== undefined ? 1 : 0) +
    (matcher.status !== undefined ? 1 : 0) +
    (matcher.message !== undefined ? 1 : 0)
  );
}
