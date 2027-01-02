import {
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";

/**
 * Returns the error to throw for a create that failed. A name that is taken
 * gives IAM's own error, because deploy takes over a resource that is reported
 * with `ResourceAlreadyExistsError`.
 */
export function createError(error: unknown): unknown {
  const known = matchError(error);
  if (known?.kind === "already exists") return error;
  return mapToStandardCreateError(error, { known });
}

/** Returns the error to throw for a read of the resource `name` that failed. */
export function readError(name: string, error: unknown): unknown {
  const known = matchError(error);
  if (known?.kind === "not found") {
    return new ResourceNotFoundError(`${name} was not found`, { cause: error });
  }
  return mapToStandardError(error, { known });
}

/**
 * Waits for a delete. It succeeds if the resource is already gone. If IAM
 * refuses the delete, the error ends with `advice`.
 */
export async function confirmDelete(
  call: Promise<unknown>,
  advice: string,
): Promise<void> {
  try {
    await call;
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "not found") return;
    if (known?.kind === "refused") {
      throw new ResourceDeletionRefusedError(
        `${(error as Error).message} ${advice}`,
        { cause: error },
      );
    }
    throw mapToStandardError(error, { known });
  }
}
