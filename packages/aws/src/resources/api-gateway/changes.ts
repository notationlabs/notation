// API Gateway's update calls change only the members and entries that they
// are given, so removing a member or an entry takes a separate call or a
// special value. These helpers find what a change removes.

/** Returns whether `current` has a member that `desired` leaves out. */
export function losesMember(
  current: object | undefined,
  desired: object,
): boolean {
  return Object.keys(current ?? {}).some(
    (name) => (desired as Record<string, unknown>)[name] === undefined,
  );
}

/**
 * Returns a function that gives the value of a param for an update call, which
 * keeps each field that it isn't given. For a param that the patch removes,
 * the function returns `cleared`, the value that removes the field or sets it
 * back to the value of a new resource.
 */
export function withCleared<Params extends object>(
  patch: Partial<Params>,
  params: Params,
) {
  return <Name extends keyof Params>(
    name: Name,
    cleared: Params[Name] | undefined,
  ) => (name in patch && params[name] === undefined ? cleared : params[name]);
}

/** Returns the keys of `current` that `desired` leaves out. */
export function removedKeys(
  current: Record<string, unknown> | undefined,
  desired: Record<string, unknown> | undefined,
): string[] {
  return Object.keys(current ?? {}).filter(
    (key) => !Object.hasOwn(desired ?? {}, key),
  );
}

/**
 * Returns `desired`, with an entry of `""` for each key of `current` that
 * `desired` leaves out. An update call that takes such a map reads `""` as a
 * removal.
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
 * Returns `desired`, with `{}` for each status code of `current` that
 * `desired` leaves out, and `""` for each mapping that it leaves out of a
 * status code that it keeps. UpdateIntegration reads these values as removals
 * of response parameters.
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
