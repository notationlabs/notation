import { isPlainObject } from "@notation/resource";

/**
 * Returns a value to send with an update that removes what it leaves out: that
 * of config, with the live members that config never set. Without them, an
 * update would remove what a crawler or a query engine needs, such as the
 * `metadata_location` of an Iceberg table. Entries of a list that have a `Name`,
 * such as columns, also keep these members.
 */
export function withLiveMembers<T>(
  live: T | undefined,
  previous: T | undefined,
  wanted: T | undefined,
): T | undefined {
  return merged(live, previous, wanted) as T | undefined;
}

function merged(live: unknown, previous: unknown, wanted: unknown): unknown {
  if (isMissing(wanted)) {
    if (isMissing(live) || isMissing(previous)) return live ?? undefined;
    // The last deploy set this, or a part of it.
    if (!isPlainObject(live) || !isPlainObject(previous)) return undefined;
    const rest = mergedMembers(live, previous, {});
    return Object.keys(rest).length > 0 ? rest : undefined;
  }
  if (Array.isArray(wanted)) {
    return wanted.map((entry) =>
      isPlainObject(entry) && typeof entry.Name === "string"
        ? merged(named(live, entry.Name), named(previous, entry.Name), entry)
        : entry,
    );
  }
  if (!isPlainObject(wanted)) return wanted;
  return mergedMembers(
    isPlainObject(live) ? live : {},
    isPlainObject(previous) ? previous : {},
    wanted,
  );
}

const mergedMembers = (
  live: Record<string, unknown>,
  previous: Record<string, unknown>,
  wanted: Record<string, unknown>,
): Record<string, unknown> =>
  Object.fromEntries(
    [...new Set([...Object.keys(live), ...Object.keys(wanted)])].flatMap(
      (name) => {
        const value = merged(live[name], previous[name], wanted[name]);
        return value === undefined ? [] : [[name, value]];
      },
    ),
  );

/** Returns the entry of a list that has the name. */
export const named = (list: unknown, name: string): unknown =>
  Array.isArray(list)
    ? list.find((entry) => isPlainObject(entry) && entry.Name === name)
    : undefined;

const isMissing = (value: unknown): value is null | undefined =>
  value === null || value === undefined;

/**
 * Returns the settings of a request that config doesn't have, by their path, to
 * name and hide them in an error. Lists are compared as a whole.
 */
export function settingsOfOthers(
  sent: object,
  config: object,
  path = "",
): Record<string, unknown> {
  const own = config as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(sent).flatMap(([name, value]) => {
      const at = path ? `${path}.${name}` : name;
      if (isMissing(value)) return [];
      if (isMissing(own[name])) return [[at, value]];
      return isPlainObject(value) && isPlainObject(own[name])
        ? Object.entries(settingsOfOthers(value, own[name], at))
        : [];
    }),
  );
}
