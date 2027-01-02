import { matchError } from "@notation/blueprints-core";
import { ResourceNotFoundError } from "@notation/resource";
import { mapToStandardError } from "src/resources/utils/errors";

/** Makes a read. Throws the error for a missing resource if AWS can't find it. */
export async function readOrMissing<T>(
  name: string,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const known = matchError(error);
    if (known?.kind !== "not found") throw mapToStandardError(error, { known });
    throw new ResourceNotFoundError(`${name} was not found`, { cause: error });
  }
}

/** Returns undefined in place of the error for a missing resource. */
export async function orMissing<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (ResourceNotFoundError.is(error)) return undefined;
    throw error;
  }
}

/** Makes a call that changes a resource. */
export async function change<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/** Makes a call that removes something. Succeeds when it is already gone. */
export async function remove(call: () => Promise<unknown>): Promise<void> {
  try {
    await call();
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "not found") return;
    throw mapToStandardError(error, { known });
  }
}

/** Returns the first param of `names` that the config sets no longer. */
export const removedParam = <K extends string>(
  previous: { [name in K]?: unknown },
  desired: { [name in K]?: unknown },
  names: readonly K[],
): K | undefined =>
  names.find(
    (name) => previous[name] !== undefined && desired[name] === undefined,
  );
