// API Gateway's update calls change only the members and entries that they
// are given, so removing one takes a call or a value of its own. These
// helpers find what a change removes.

/** Whether `current` has a member that `desired` leaves out. */
export function losesMember(
  current: object | undefined,
  desired: object,
): boolean {
  return Object.keys(current ?? {}).some(
    (name) => (desired as Record<string, unknown>)[name] === undefined,
  );
}

/** The keys of `current` that `desired` leaves out. */
export function removedKeys(
  current: Record<string, unknown> | undefined,
  desired: Record<string, unknown> | undefined,
): string[] {
  return Object.keys(current ?? {}).filter((key) => !(key in (desired ?? {})));
}

/**
 * `desired`, with an entry of `""` for each key of `current` that it leaves
 * out, which an update call that takes such a map reads as a removal.
 */
export function withRemovedEntries(
  current: Record<string, string> | undefined,
  desired: Record<string, string> | undefined,
): Record<string, string> | undefined {
  const removed = removedKeys(current, desired);
  if (removed.length === 0) return desired;
  return {
    ...desired,
    ...Object.fromEntries(removed.map((key) => [key, ""])),
  };
}

/**
 * `desired`, with `{}` for each status code of `current` that it leaves out,
 * and `""` for each mapping that it leaves out of a status code that it
 * keeps, which UpdateIntegration reads as removals of response parameters.
 */
export function withRemovedMappings(
  current: Record<string, Record<string, string>> | undefined,
  desired: Record<string, Record<string, string>> | undefined,
): Record<string, Record<string, string>> | undefined {
  const request: Record<string, Record<string, string>> = { ...desired };
  for (const [code, mappings] of Object.entries(current ?? {})) {
    const kept = desired?.[code];
    const removed = removedKeys(mappings, kept);
    request[code] = kept
      ? { ...kept, ...Object.fromEntries(removed.map((key) => [key, ""])) }
      : {};
  }
  return Object.keys(request).length > 0 ? request : desired;
}
