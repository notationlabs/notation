import { isPlainObject, sameValue } from "@notation/resource";
import { sortedJson } from "@notation/utils";

/** The names of the members whose list means something by its order. */
export type OrderedLists = ReadonlySet<string>;

/**
 * Returns the value without members that are null or undefined, and with each
 * list sorted. The lists in `ordered` keep their order.
 */
export function canonical(
  value: unknown,
  ordered: OrderedLists,
  name = "",
): unknown {
  if (Array.isArray(value)) {
    const entries = value.map((entry) => canonical(entry, ordered));
    return ordered.has(name) ? entries : sortBy(entries, sortedJson.encode);
  }
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, member]) =>
      member === undefined || member === null
        ? []
        : [[key, canonical(member, ordered, key)]],
    ),
  );
}

/**
 * Returns the live value in the form of config, so that a plan shows only what
 * differs: config itself if nothing does, without the defaults that config
 * leaves out, and with lists in the order of config.
 *
 * `full` is config with every default. `full` and `live` are canonical.
 */
export function inFormOf(
  config: unknown,
  full: unknown,
  live: unknown,
  ordered: OrderedLists,
  name = "",
): unknown {
  if (sameValue(full, live)) return config;
  if (Array.isArray(config) && Array.isArray(full) && Array.isArray(live)) {
    const names = config.map(identity);
    const position = (entry: unknown) => names.indexOf(identity(entry));
    const entries = live.map((entry) => {
      const at = position(entry);
      if (at === -1) return entry;
      const fullEntry = full.find((other) => identity(other) === names[at]);
      return inFormOf(config[at], fullEntry, entry, ordered);
    });
    if (ordered.has(name)) return entries;
    return sortBy(entries, (entry) => {
      const at = position(entry);
      return at === -1 ? config.length : at;
    });
  }
  if (isPlainObject(config) && isPlainObject(full) && isPlainObject(live)) {
    return Object.fromEntries(
      Object.entries(live).flatMap(([key, member]) => {
        const value = inFormOf(config[key], full[key], member, ordered, key);
        return value === undefined ? [] : [[key, value]];
      }),
    );
  }
  return live;
}

// What tells the entries of a list apart. An entry without any of these names
// is matched as a whole.
const identity = (entry: unknown): string => {
  if (!isPlainObject(entry)) return sortedJson.encode(entry);
  const name =
    entry.Id ??
    entry.Name ??
    entry.PathPattern ??
    entry.ErrorCode ??
    entry.EventType ??
    entry.OriginId;
  return sortedJson.encode(name ?? entry);
};

function sortBy<T>(entries: T[], by: (entry: T) => string | number): T[] {
  return entries
    .map((entry) => ({ entry, key: by(entry) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ entry }) => entry);
}
