import {
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
} from "./resource-operation";

/**
 * The kinds of error that a blueprint gives. They are the `ErrorKind` of
 * `@notation/blueprints`. The provider packages test that the two stay the
 * same.
 */
export type KnownErrorKind =
  | "refused"
  | "not found"
  | "already exists"
  | "retry"
  | "quota"
  | "invalid input"
  | "permission"
  | "unknown";

/**
 * An error that a blueprint lists for a call, such as an entry of `errors`
 * of a client in `@notation/blueprints`. A `BlueprintError` of that package
 * is a `KnownError`.
 */
export interface KnownError {
  readonly kind: KnownErrorKind;
  /** The provider's code. Absent when the blueprint shows no code. */
  readonly code?: string;
  /**
   * Whether a call that returned the error can have changed the resource:
   * `true` when it can, `false` when it changed nothing. Absent when the
   * blueprint doesn't say.
   */
  readonly callMayHaveApplied?: boolean;
}

/**
 * What a provider's `send` does when a call fails with an error that the
 * blueprint lists:
 * - `"return undefined"` returns undefined in place of the call's answer.
 *   A read or a delete uses it for a resource that is gone.
 * - `{ message }` throws an error with this message. The call's error is its
 *   cause.
 */
export type ErrorAction = "return undefined" | MessageAction;

export type MessageAction = { readonly message: string };

// An entry without a code has no `code` member, so `E["code"]` can't be read
// from a union with such an entry.
type CodeOf<E> = E extends { readonly code: infer C extends string }
  ? C
  : never;

/**
 * Actions by the kind or the code of the blueprint's error, such as
 * `{ "not found": "return undefined" }`. The action of an error's code wins
 * over the action of its kind. `A` limits the actions, such as to
 * `MessageAction` for actions that never return undefined.
 */
export type ErrorActions<
  E extends KnownError,
  A extends ErrorAction = ErrorAction,
> = {
  readonly [K in E["kind"] | CodeOf<E>]?: A;
};

const RETRY_AFTER_MS = 10_000;

/**
 * Acts on an error that the blueprint lists for the call that threw `error`.
 * Returns undefined for a `"return undefined"` action, and throws in every
 * other case. Without an action for the error's code or kind:
 * - a `retry` error throws `ResourceOperationPendingError`, so that deploy
 *   tries the operation again after 10 seconds.
 * - an `already exists` error of a create throws
 *   `ResourceAlreadyExistsError`, so that deploy takes over the existing
 *   resource.
 * - every other error is thrown unchanged.
 */
export function actOnError(
  known: KnownError,
  error: unknown,
  actions: Readonly<Partial<Record<string, ErrorAction>>> | undefined,
  options: {
    /** Whether the call that threw `error` creates the resource. */
    readonly create: boolean;
    /**
     * The message of the error that is thrown for a `retry` or an
     * `already exists` error without an action, such as one that names the
     * call. `error`'s message by default.
     */
    readonly message?: string;
  },
): undefined {
  const action =
    (known.code !== undefined ? actionOf(actions, known.code) : undefined) ??
    actionOf(actions, known.kind);
  if (action === "return undefined") return undefined;
  if (action) throw new Error(action.message, { cause: error });

  const message =
    options.message ?? (error instanceof Error ? error.message : String(error));
  if (known.kind === "retry") {
    throw new ResourceOperationPendingError(message, {
      retryAfterMs: RETRY_AFTER_MS,
      throttled: true,
      cause: error,
    });
  }
  if (known.kind === "already exists" && options.create) {
    throw new ResourceAlreadyExistsError(message, { cause: error });
  }
  throw error;
}

// An action is read only from the object's own keys, so that a code or a kind
// such as `toString` doesn't find a member of Object.prototype.
function actionOf(
  actions: Readonly<Partial<Record<string, ErrorAction>>> | undefined,
  key: string,
): ErrorAction | undefined {
  return actions && Object.hasOwn(actions, key) ? actions[key] : undefined;
}

/**
 * Makes calls that a create makes after the call that created the resource,
 * such as a call that sets the retention of a log group. Any error of `fn`
 * becomes `ResourceCreationUnknownError`, because the resource exists. Deploy
 * then reads the resource and updates it to match the config. Without it, a
 * `retry` error of such a call would throw `ResourceOperationPendingError`,
 * which tells deploy that the create made nothing.
 */
export async function afterCreate<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (ResourceCreationUnknownError.is(error)) throw error;
    throw new ResourceCreationUnknownError(
      `The resource was created, but a call after the create failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

/**
 * Whether a create that failed may still have made the resource. When the
 * blueprint gives the error a `callMayHaveApplied`, that value is the answer.
 * Otherwise the create may have made the resource when `outcomeUnknown` is
 * true and the blueprint doesn't list the error or gives it the kind `retry`
 * or `unknown`. An error of another kind means that the provider refused the call.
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
