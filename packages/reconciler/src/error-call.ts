import { errorMetadata, type ErrorMetadata } from "@notation/blueprints-core";
import { scrubError } from "@notation/utils";

// `errorMetadata` reads a mark that isn't enumerable, and the durable runtime
// records only an error's enumerable fields. So a step copies the details of
// the failed call to this field of the error it throws, which the runtime
// records.
const FIELD = "errorCall";

/**
 * Prepares an error that a provider threw for a step to record: removes the
 * secret values of the process, as a provider can echo a value back in an
 * error, and keeps the details of the call that failed, which
 * `readErrorCall` reads.
 */
export function recordableError<T>(error: T): T {
  scrubError(error);
  const call = errorMetadata(error);
  if (call && error instanceof Error && Object.isExtensible(error)) {
    Object.defineProperty(error, FIELD, {
      value: { ...call },
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return error;
}

/**
 * Reads the details of the call of a Blueprints client that threw `error`,
 * or an error in its chain of `cause`. Reads them from the error itself, or
 * from what `recordableError` kept when a step recorded it.
 */
export function readErrorCall(error: unknown): ErrorMetadata | undefined {
  const call = errorMetadata(error);
  if (call) return call;
  const seen = new Set<unknown>();
  for (let e = error; e instanceof Error && !seen.has(e); e = e.cause) {
    seen.add(e);
    if (Object.hasOwn(e, FIELD)) {
      return (e as Error & { [FIELD]: ErrorMetadata })[FIELD];
    }
  }
  return undefined;
}
