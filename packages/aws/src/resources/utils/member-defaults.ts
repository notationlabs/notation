import {
  isPlainObject,
  isUnknownAfterApply,
  sameValue,
} from "@notation/resource";

/**
 * Returns a read without the members that the config leaves out and that have
 * their default. AWS returns these, and deploy would take each of them for a
 * change that was made outside deploy. A member with another value stays,
 * because someone has set it.
 *
 * A path names a member with a dot, and has `[]` after a list or a map, such as
 * `Rules[].Priority`. Lists are compared entry by entry, and stay as they were
 * read if the config has another number of entries.
 */
export function withoutDefaults<T extends object>(
  read: T,
  config: object | undefined,
  defaults: Record<string, unknown>,
): T {
  return Object.entries(defaults).reduce<unknown>(
    (rest, [path, value]) => without(rest, config, path.split("."), value),
    read,
  ) as T;
}

function without(
  read: unknown,
  config: unknown,
  [segment, ...rest]: string[],
  value: unknown,
): unknown {
  if (!isPlainObject(read) || !isPlainObject(config)) return read;
  if (isUnknownAfterApply(config)) return read;
  const name = segment!.replace(/\[\]$/, "");
  if (!Object.hasOwn(read, name)) return read;
  if (rest.length === 0) {
    if (config[name] !== undefined || !sameValue(read[name], value)) {
      return read;
    }
    const { [name]: _, ...others } = read;
    return others;
  }
  const inside = (own: unknown, wanted: unknown) =>
    without(own, wanted, rest, value);
  const member =
    name === segment
      ? inside(read[name], config[name])
      : eachEntry(read[name], config[name], inside);
  return { ...read, [name]: member };
}

function eachEntry(
  read: unknown,
  config: unknown,
  change: (read: unknown, config: unknown) => unknown,
): unknown {
  if (Array.isArray(read) && Array.isArray(config)) {
    return read.length === config.length
      ? read.map((entry, i) => change(entry, config[i]))
      : read;
  }
  if (!isPlainObject(read) || !isPlainObject(config)) return read;
  if (isUnknownAfterApply(config)) return read;
  return Object.fromEntries(
    Object.entries(read).map(([key, entry]) => [
      key,
      change(entry, config[key]),
    ]),
  );
}
