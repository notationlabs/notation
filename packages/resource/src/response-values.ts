/**
 * Returns `?name=value` for the values that are set, or `""` when none are.
 * Encodes as `URLSearchParams` does, so that a request's bytes don't depend on
 * the runtime.
 */
export function query(values: Record<string, unknown>): string {
  const search = Object.entries(definedStrings(values))
    .map(([name, value]) => `${formEncode(name)}=${formEncode(value)}`)
    .join("&");
  return search ? `?${search}` : "";
}

const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

// `encodeURIComponent` leaves `!'()~` as they are and sends a space as
// `%20`. A form encodes them, and sends a space as `+`.
function formEncode(text: string): string {
  return encodeURIComponent(text.replace(LONE_SURROGATE, "\uFFFD"))
    .replace(
      /[!'()~]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    )
    .replace(/%20/g, "+");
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
