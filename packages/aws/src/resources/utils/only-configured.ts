import { isPlainObject, isUnknownAfterApply } from "@notation/resource";

/**
 * Returns a read without the members that the config leaves out. AWS fills in
 * such members, and deploy would take each of them for a change that was made
 * outside deploy. So it also can't see one that someone else has set.
 *
 * Lists are compared entry by entry, and stay as they were read if the config
 * has another number of entries.
 */
export function onlyConfigured<T>(read: T, config: unknown): T {
  return filtered(read, config) as T;
}

/** Does the same for the params in `names` of a whole read. */
export function withoutFilledIn<T extends object>(
  read: T,
  config: object | undefined,
  names: (keyof T & string)[],
): T {
  const kept = { ...read };
  for (const name of names) {
    kept[name] = onlyConfigured(
      read[name],
      (config as Record<string, unknown> | undefined)?.[name],
    );
  }
  return kept;
}

function filtered(read: unknown, config: unknown): unknown {
  if (Array.isArray(read) && Array.isArray(config)) {
    return read.length === config.length
      ? read.map((entry, i) => filtered(entry, config[i]))
      : read;
  }
  if (!isPlainObject(read) || !isPlainObject(config)) return read;
  if (isUnknownAfterApply(config)) return read;
  return Object.fromEntries(
    Object.entries(read).flatMap(([name, value]) =>
      config[name] === undefined ? [] : [[name, filtered(value, config[name])]],
    ),
  );
}
