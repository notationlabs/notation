/** Returns `?name=value` for the values that are set, or `""` when none are. */
export function query(values: Record<string, unknown>): string {
  const search = Object.entries(definedStrings(values))
    .map(
      ([name, value]) =>
        `${encodeURIComponent(name)}=${encodeURIComponent(value)}`,
    )
    .join("&");
  return search ? `?${search}` : "";
}

/** Returns the values that are set, as strings. */
export function definedStrings(
  values: Record<string, unknown>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([name, value]) => [name, String(value)]),
  );
}

/**
 * Removes every `null` member, also inside objects and lists. Some APIs
 * return `null` for a member without a value, and a resource leaves it out.
 */
export function withoutNulls<T>(value: T): WithoutNulls<T> {
  if (Array.isArray(value)) {
    return value.map(withoutNulls) as WithoutNulls<T>;
  }

  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, member]) => member !== null)
        .map(([name, member]) => [name, withoutNulls(member)]),
    ) as WithoutNulls<T>;
  }

  return value as WithoutNulls<T>;
}

export type WithoutNulls<T> = T extends (infer I)[]
  ? WithoutNulls<I>[]
  : T extends object
    ? { [K in keyof T]: WithoutNulls<Exclude<T[K], null>> }
    : T;
