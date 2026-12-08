import { matchError, type ErrorEntry } from "@notation/blueprints-core";
import {
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
} from "./resource-operation";

const RETRY_AFTER_MS = 10_000;

export interface StandardErrorOptions {
  /**
   * The blueprint error that `error` matched, such as the result of
   * `matchError(error, client.method)`. Passing it, even as `undefined`, is
   * authoritative: `undefined` means the call's blueprint doesn't list the
   * error. `matchError(error)` when it isn't passed.
   */
  readonly known?: ErrorEntry;
}

export interface StandardCreateErrorOptions extends StandardErrorOptions {
  /**
   * True when it can't be known from `error` whether the call changed
   * something: a network failure, a timeout or a server error. The provider
   * package decides it from the error alone.
   */
  readonly outcomeUnknown: boolean;
}

/**
 * Returns the error to throw for an error of a provider call that the
 * resource doesn't handle itself. A `retry` error maps to
 * `ResourceOperationPendingError`, so that deploy tries the operation again
 * after 10 seconds. Every other error is returned unchanged, so the result is
 * `unknown` like the error that was caught.
 */
export function standardError(
  error: unknown,
  options: StandardErrorOptions = {},
): unknown {
  const known = "known" in options ? options.known : matchError(error);
  if (known?.kind === "retry") {
    return new ResourceOperationPendingError(messageOf(error), {
      retryAfterMs: RETRY_AFTER_MS,
      throttled: true,
      cause: error,
    });
  }
  return error;
}

/**
 * Returns the error to throw for an error of the call that creates a
 * resource:
 * - `ResourceCreationUnknownError` when the create may still have made the
 *   resource, so that deploy looks for it. When the blueprint's entry for
 *   the error sets `callMayHaveApplied`, that value is used. Otherwise the
 *   create may have applied when `outcomeUnknown` is true and the blueprint
 *   has no entry for the error, or its entry has the kind `retry` or
 *   `unknown`.
 * - `ResourceAlreadyExistsError` for an `already exists` error, so that
 *   deploy takes over the existing resource.
 * - what {@link standardError} returns in every other case.
 */
export function standardCreateError(
  error: unknown,
  options: StandardCreateErrorOptions,
): unknown {
  const known = "known" in options ? options.known : matchError(error);
  const mayHaveApplied =
    known?.callMayHaveApplied ??
    (options.outcomeUnknown &&
      (known === undefined ||
        known.kind === "retry" ||
        known.kind === "unknown"));
  if (mayHaveApplied) {
    return new ResourceCreationUnknownError(messageOf(error), { cause: error });
  }
  if (known?.kind === "already exists") {
    return new ResourceAlreadyExistsError(messageOf(error), { cause: error });
  }
  return standardError(error, { known });
}

/**
 * Returns `ResourceCreationUnknownError` for an error of a call that a create
 * makes after the resource exists, such as one that configures the resource
 * after the call that creates it. Deploy then reads the resource and updates
 * it to match the config. Without it, deploy would treat a `retry` error of
 * such a call as a create that made nothing.
 */
export function createdError(error: unknown): ResourceCreationUnknownError {
  return new ResourceCreationUnknownError(messageOf(error), { cause: error });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
