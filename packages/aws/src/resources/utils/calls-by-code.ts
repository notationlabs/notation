import {
  errorMetadata,
  matchError,
  type ErrorEntry,
} from "@notation/blueprints-core";
import {
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import {
  awsCallMayHaveTakenEffect,
  mapToCreatedError,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { waiting } from "src/resources/utils/wait";

/**
 * Returns functions that make the calls of a service, and that know the errors
 * in `kinds` by their code alone. Use it if AWS documents two HTTP statuses for
 * the same error, because the blueprint's client then matches only one of them.
 */
export function callsByCode(kinds: Record<string, ErrorEntry["kind"]>) {
  const knownError = (error: unknown): ErrorEntry | undefined => {
    const kind = kinds[errorMetadata(error)?.code ?? ""];
    return kind ? { kind } : matchError(error);
  };

  /** Makes a call after which a missing resource is an error like any other. */
  async function change<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      throw mapToStandardError(error, { known: knownError(error) });
    }
  }

  return {
    change,

    /** Makes a read. Throws the error for a missing resource if it is gone. */
    async read<T>(name: string, call: () => Promise<T>): Promise<T> {
      try {
        return await call();
      } catch (error) {
        const known = knownError(error);
        if (known?.kind === "not found") {
          throw new ResourceNotFoundError(`${name} was not found`, {
            cause: error,
          });
        }
        throw mapToStandardError(error, { known });
      }
    },

    /**
     * Makes the call that creates a resource. If the resource exists, this
     * throws a plain error with the `taken` message, because deploy takes over
     * a resource that is reported as existing.
     */
    async create<T>(call: () => Promise<T>, taken?: string): Promise<T> {
      try {
        return await call();
      } catch (error) {
        const known = knownError(error);
        if (known?.kind === "already exists") {
          throw taken === undefined
            ? error
            : new Error(taken, { cause: error });
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    /**
     * Reads how far a create is that AWS has accepted. Never throws an error
     * that makes deploy forget the create: it reads again after one that can go
     * away, and after any other, deploy records that the outcome is unknown.
     */
    async createStatus<T>(
      reason: string,
      context: ResourceOperationContext | undefined,
      call: () => Promise<T>,
    ): Promise<T> {
      try {
        return await change(call);
      } catch (error) {
        throw ResourceOperationPendingError.is(error) ||
          awsCallMayHaveTakenEffect(error)
          ? waiting(reason, context)
          : mapToCreatedError(error);
      }
    },

    /**
     * Makes a call that removes something, and returns undefined if it is
     * already gone. `advice` follows the error if AWS refuses to remove it.
     */
    async remove<T>(
      call: () => Promise<T>,
      advice: string,
    ): Promise<T | undefined> {
      try {
        return await call();
      } catch (error) {
        const known = knownError(error);
        if (known?.kind === "not found") return undefined;
        if (known?.kind === "refused") {
          throw new ResourceDeletionRefusedError(
            `${(error as Error).message} ${advice}`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
    },
  };
}
