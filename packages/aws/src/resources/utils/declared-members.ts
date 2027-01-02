import { isPlainObject, isUnknownAfterApply } from "@notation/resource";

type Options = {
  /**
   * The names of members whose keys the user chooses, such as `tags`. They are
   * compared as a whole.
   */
  maps?: readonly string[];
};

/**
 * Returns a read without the members that config doesn't have and for which
 * `isDefault` returns true. A service fills in defaults, and deploy would
 * otherwise find a difference each time. Entries of a list are compared with
 * the entry of config at the same place.
 */
export function declaredMembers<T>(
  read: T,
  config: unknown,
  options: Options & { isDefault: (path: string, value: unknown) => boolean },
  path = "",
): T {
  if (Array.isArray(read)) {
    const entries = Array.isArray(config) ? config : [];
    return read.map((entry, index) =>
      declaredMembers(entry, entries[index], options, path),
    ) as T;
  }
  if (!isPlainObject(read)) return read;
  const members = isPlainObject(config) ? config : {};
  return Object.fromEntries(
    Object.entries(read).flatMap(([name, value]) => {
      const at = path ? `${path}.${name}` : name;
      if (value == null) return [];
      if (members[name] === undefined && options.isDefault(at, value)) {
        return [];
      }
      if (options.maps?.includes(name)) return [[name, value]];
      return [[name, declaredMembers(value, members[name], options, at)]];
    }),
  ) as T;
}

/**
 * Returns the members of a read that config has. Use it if the blueprint
 * doesn't list what the service fills in, so deploy can't tell a default from
 * a change.
 */
export const onlyDeclared = <T>(
  read: T,
  config: unknown,
  maps?: readonly string[],
): T | undefined =>
  config === undefined || read == null
    ? undefined
    : declaredMembers(read, config, { maps, isDefault: () => true });

/**
 * Returns the path of the first member that `previous` has and `desired`
 * lacks, for settings that the service can't reset. Lists and `maps` are sent
 * whole, so their entries aren't checked.
 */
export function removedMember(
  previous: unknown,
  desired: unknown,
  options: Options & { resets?: readonly string[] } = {},
  path = "",
): string | undefined {
  if (!isPlainObject(previous) || isUnknownAfterApply(desired)) return;
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) continue;
    const at = path ? `${path}.${name}` : name;
    if (options.resets?.includes(at)) continue;
    const next = isPlainObject(desired) ? desired[name] : undefined;
    if (next === undefined) return at;
    if (options.maps?.includes(name)) continue;
    const found = removedMember(value, next, options, at);
    if (found) return found;
  }
  return undefined;
}
