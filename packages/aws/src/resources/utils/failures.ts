/**
 * Throws if the answer of a call lists failures. A call that takes a list, such
 * as `DeleteTaskDefinitions`, succeeds even if it fails for every entry.
 */
export function checkFailures(call: string, failures: unknown): void {
  const count =
    typeof failures === "number"
      ? failures
      : Object.keys(failures ?? {}).length;
  if (count > 0) {
    throw new Error(`${call} failed: ${JSON.stringify(failures)}`);
  }
}
