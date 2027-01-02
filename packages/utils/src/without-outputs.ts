/**
 * Returns a copy of a value from a read without the members that only the
 * service sets. The config can't contain them, so deploy would take them for a
 * change that was made outside deploy.
 *
 * A path starts inside the value. `[]` stands for every entry of a list or a
 * map, such as in `[].nextBackup`.
 */
export function withoutOutputs<T>(value: T, paths: string[]): T {
  return paths.reduce<unknown>(
    (rest, path) => without(rest, path.match(/\[\]|[^.[\]]+/g) ?? []),
    value,
  ) as T;
}

function without(value: unknown, [name, ...rest]: string[]): unknown {
  if (typeof value !== "object" || value === null || name === undefined) {
    return value;
  }
  if (name === "[]") {
    return Array.isArray(value)
      ? value.map((entry) => without(entry, rest))
      : Object.fromEntries(
          Object.entries(value).map(([key, entry]) => [
            key,
            without(entry, rest),
          ]),
        );
  }
  if (!Object.hasOwn(value, name)) return value;
  const { [name]: member, ...others } = value as Record<string, unknown>;
  return rest.length === 0
    ? others
    : { ...others, [name]: without(member, rest) };
}
