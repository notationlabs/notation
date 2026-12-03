import {
  ResourceAlreadyExistsError,
  ResourceOperationPendingError,
} from "./resource-operation";

/**
 * An error that a blueprint lists for a call, as `match` from
 * `@notation/blueprints` returns it.
 */
export type KnownError = {
  readonly kind: string;
  readonly code?: string;
  /**
   * Whether a call that returned the error can have changed the resource.
   * Absent when the blueprint doesn't say.
   */
  readonly callMayHaveApplied?: boolean;
};

/**
 * What a provider's `send` does when a call fails with an error that the
 * blueprint lists:
 * - `"fail"` throws the provider's error.
 * - `"alreadyExists"` throws `ResourceAlreadyExistsError`, so that deploy
 *   takes over the existing resource. Use it on a create only.
 * - `{ message }` throws an error with this message.
 * - `{ value }` returns the value.
 * - `{ retryAfterSeconds }` throws `ResourceOperationPendingError`, so that
 *   deploy tries the operation again after that many seconds. The error says
 *   nothing about whether the resource exists.
 */
export type ErrorAction =
  | "fail"
  | "alreadyExists"
  | { readonly message: string }
  | { readonly value: unknown }
  | { readonly retryAfterSeconds: number };

// An entry without a code has no `code` member, so `E["code"]` can't be read
// from a union with such an entry.
type CodeOf<E> = E extends { readonly code: infer C extends string }
  ? C
  : never;

/**
 * Actions by the kind or the code of the blueprint's error, such as
 * `{ "not found": { value: undefined } }`. The action of an error's code wins
 * over the action of its kind.
 */
export type ErrorActions<E extends KnownError> = {
  readonly [K in E["kind"] | CodeOf<E>]?: ErrorAction;
};

/**
 * `ErrorActions` that has no key other than a kind or a code of `E`, for the
 * parameter of a provider's `send`, so that tsc refuses a misspelt kind.
 */
export type OnlyErrorActions<E extends KnownError, A> = A &
  ErrorActions<E> & {
    readonly [K in Exclude<keyof A, E["kind"] | CodeOf<E>>]: never;
  };

/** The type of the values that the `{ value }` actions return. */
export type ActionValue<A> = {
  [K in keyof A]-?: A[K] extends { readonly value: infer V } ? V : never;
}[keyof A];

const RETRY_AFTER_SECONDS = 10;

/**
 * Returns the action for an error that the blueprint lists. Without an action
 * for the error's code or kind, a `retry` error is tried again after 10
 * seconds, an `already exists` error of a create takes over the existing
 * resource, and every other error fails.
 */
export function errorAction(
  known: KnownError,
  actions: Partial<Record<string, ErrorAction>>,
  call: "create" | "other",
): ErrorAction {
  const own =
    (known.code !== undefined ? actions[known.code] : undefined) ??
    actions[known.kind];
  if (own) return own;
  if (known.kind === "retry") return { retryAfterSeconds: RETRY_AFTER_SECONDS };
  if (known.kind === "already exists" && call === "create") {
    return "alreadyExists";
  }
  return "fail";
}

/**
 * Applies the action to the error that a call threw. Returns the value of a
 * `{ value }` action, and throws for every other action.
 */
export function applyErrorAction(action: ErrorAction, error: unknown): unknown {
  if (action === "fail") throw error;
  const message = error instanceof Error ? error.message : String(error);
  if (action === "alreadyExists") {
    throw new ResourceAlreadyExistsError(message, { cause: error });
  }
  if ("value" in action) return action.value;
  if ("retryAfterSeconds" in action) {
    throw new ResourceOperationPendingError(message, {
      retryAfterMs: action.retryAfterSeconds * 1000,
      throttled: true,
      cause: error,
    });
  }
  throw new Error(action.message, { cause: error });
}

/**
 * Whether a create that failed may still have made the resource. When the
 * blueprint gives the error a `callMayHaveApplied`, that value is the answer.
 * Otherwise the create may have made the resource when `outcomeUnknown` is
 * true and the blueprint doesn't list the error or gives it the kind `retry`
 * or `unknown`. An error of another kind says that the provider refused the call.
 */
export function createMayHaveApplied(
  known: KnownError | undefined,
  /**
   * True when the error that the call threw doesn't tell whether the call
   * changed something: a network failure, a timeout or a server error. The
   * provider's `send` decides it from the error alone.
   */
  outcomeUnknown: boolean,
): boolean {
  if (known?.callMayHaveApplied !== undefined) return known.callMayHaveApplied;
  return (
    outcomeUnknown &&
    (known === undefined || known.kind === "retry" || known.kind === "unknown")
  );
}
