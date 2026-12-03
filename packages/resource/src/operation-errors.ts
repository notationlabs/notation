import {
  ResourceAlreadyExistsError,
  ResourceOperationPendingError,
} from "./resource-operation";

/** Exact text, or text that includes a substring or matches a regex. */
export type TextMatcher =
  string | { readonly includes?: string; readonly matches?: string };

/**
 * What a provider's `send` does when a failed call matches the error:
 * - `"fail"` throws the provider's error.
 * - `"alreadyExists"` throws `ResourceAlreadyExistsError`, so that deploy
 *   takes over the existing resource. Use it on a create only.
 * - `{ message }` throws an error with this message.
 * - `{ value }` returns the value.
 * - `{ retryAfterSeconds }` throws `ResourceOperationPendingError`, so that
 *   deploy tries the operation again after that many seconds.
 */
export type ErrorAction =
  | "fail"
  | "alreadyExists"
  | { readonly message: string }
  | { readonly value: unknown }
  | { readonly retryAfterSeconds: number };

/**
 * An error that a provider's call can fail with. Each provider has its own
 * matcher type, such as a code and a status.
 */
export type OperationError<Matcher> = {
  readonly tag: string;

  /** Alternatives: the error matches if any matcher does. */
  readonly matchers: readonly Matcher[];
  readonly action: ErrorAction;

  /**
   * Set on a server error that the blueprint says can't have taken effect,
   * so that `send` applies the action to it.
   */
  readonly notApplied?: true;
};

/** The type of the value that a `{ value }` action of the errors returns. */
export type ActionValue<Errors extends readonly OperationError<unknown>[]> =
  Errors[number]["action"] extends infer A
    ? A extends { readonly value: infer V }
      ? V
      : never
    : never;

/**
 * Returns the error whose matching matcher has the most constraints. A
 * constraint is a member of the matcher that is set. A tie goes to the error
 * listed first. A matcher without constraints matches nothing.
 */
export function findOperationError<Matcher extends object>(
  errors: readonly OperationError<Matcher>[],
  matches: (matcher: Matcher) => boolean,
): OperationError<Matcher> | undefined {
  let best: { error: OperationError<Matcher>; specificity: number } | undefined;
  for (const candidate of errors) {
    for (const matcher of candidate.matchers) {
      const specificity = Object.values(matcher).filter(
        (value) => value !== undefined,
      ).length;
      if (specificity === 0 || (best && specificity <= best.specificity)) {
        continue;
      }
      if (matches(matcher)) best = { error: candidate, specificity };
    }
  }

  return best?.error;
}

export function matchesText(matcher: TextMatcher, text: string): boolean {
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

/**
 * Handles a provider's error with the action of the matching error. Returns
 * the value of a `{ value }` action, and throws for every other action.
 *
 * A server error may have taken effect, so it is thrown unchanged unless the
 * matching error has `notApplied`. Then the provider's create wrapper can
 * report the create as unknown.
 */
export function handleOperationError<Matcher>(
  match: OperationError<Matcher> | undefined,
  error: Error,
  serverError: boolean,
): unknown {
  if (!match || (serverError && !match.notApplied)) throw error;

  const { action } = match;
  if (action === "fail") {
    // A new error, so that the create wrapper doesn't see a server error.
    if (match.notApplied) throw new Error(error.message, { cause: error });
    throw error;
  }
  if (action === "alreadyExists") {
    throw new ResourceAlreadyExistsError(error.message, { cause: error });
  }
  if ("value" in action) return action.value;
  if ("retryAfterSeconds" in action) {
    throw new ResourceOperationPendingError(error.message, {
      retryAfterMs: action.retryAfterSeconds * 1000,
      cause: error,
    });
  }
  throw new Error(action.message, { cause: error });
}
