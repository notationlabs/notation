import { errorMetadata, matchError } from "@notation/blueprints-core";
import { ResourceNotFoundError } from "@notation/resource";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";

// The blueprints record the status 404 or 429 for these errors. An answer with
// another status wouldn't match, so they are recognised by the code alone.
const KINDS: Record<string, "not found" | "retry"> = {
  ResourceNotFoundException: "not found",
  TooManyRequestsException: "retry",
};

/** Returns what a failed call means, by the code of the error if it is listed. */
export function knownError(error: unknown) {
  const kind = KINDS[errorMetadata(error)?.code ?? ""];
  return kind ? { kind } : matchError(error);
}

export const isNotFound = (error: unknown): boolean =>
  knownError(error)?.kind === "not found";

/** Returns the error to throw for a failed read of `resource`. */
export function readError(error: unknown, resource: string): unknown {
  return isNotFound(error)
    ? new ResourceNotFoundError(`${resource} was not found`, { cause: error })
    : callError(error);
}

/** Returns the error to throw for a failed update or delete. */
export const callError = (error: unknown): unknown =>
  mapToStandardError(error, { known: knownError(error) });

/** Returns the error to throw for a failed create. */
export const createError = (error: unknown): unknown =>
  mapToStandardCreateError(error, { known: knownError(error) });
