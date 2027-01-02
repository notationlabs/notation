// The values are kept on globalThis, so that every copy of this package in
// the process scrubs the same values.
const registryKey = Symbol.for("@notation/utils/secret-values");

type Registry = { values: Set<string>; patterns: string[] | undefined };

function registry(): Registry {
  const holder = globalThis as { [registryKey]?: Registry };
  holder[registryKey] ??= { values: new Set(), patterns: undefined };
  return holder[registryKey];
}

export const SCRUBBED = "<hidden>";

/** The raw value, its base64 form and its JSON-escaped form. */
function secretForms(value: string): string[] {
  if (value === "") return [];
  return [
    value,
    Buffer.from(value, "utf8").toString("base64"),
    JSON.stringify(value).slice(1, -1),
  ];
}

/**
 * Records a secret's value, so that `scrubSecretValues` removes it from text
 * for the rest of the process. It records the raw value, its base64 form and
 * its JSON-escaped form, as a provider can echo any of them back in an error.
 */
export function recordSecretValue(value: string): void {
  const { values } = registry();
  for (const form of secretForms(value)) {
    if (!values.has(form)) {
      values.add(form);
      registry().patterns = undefined;
    }
  }
}

/** Replaces each recorded secret value in `text` with `<hidden>`. */
export function scrubSecretValues(text: string): string {
  const state = registry();
  if (state.values.size === 0) return text;
  // Longest first, so that a value that contains another is replaced whole.
  state.patterns ??= [...state.values].sort((a, b) => b.length - a.length);
  let scrubbed = text;
  for (const pattern of state.patterns) {
    if (scrubbed.includes(pattern)) {
      scrubbed = scrubbed.split(pattern).join(SCRUBBED);
    }
  }
  return scrubbed;
}

const SHORT_VALUE = 8;

// A short value such as "1" is part of many words and numbers, and the
// message would be unreadable without them.
function wholeWord(value: string): RegExp {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, "g");
}

/**
 * Returns a function that removes `values` from text, without recording them
 * for the rest of the process. Use it for values that can be ordinary words,
 * such as environment variables. A value of fewer than 8 characters is
 * removed only as a whole word.
 */
export function valueScrubber(
  values: Iterable<string>,
): (text: string) => string {
  const patterns = new Set<string>();
  for (const value of values) {
    for (const form of secretForms(value)) patterns.add(form);
  }
  // Longest first, so that a value that contains another is replaced whole.
  const ordered = [...patterns].sort((a, b) => b.length - a.length);
  return (text) => {
    let safe = text;
    for (const pattern of ordered) {
      safe =
        pattern.length < SHORT_VALUE
          ? safe.replace(wholeWord(pattern), SCRUBBED)
          : safe.replaceAll(pattern, SCRUBBED);
    }
    return safe;
  };
}

/**
 * Removes recorded secret values from every string in an error. These are
 * the strings in its message and stack, in its other fields, such as the raw
 * body of a provider's answer, and in the objects, arrays and errors nested
 * in them, such as `cause` and `errors`. It changes the error in place and
 * returns it, so that the error keeps its class. A thrown string is returned
 * scrubbed. With `scrub`, such as a `valueScrubber`, it applies that function
 * instead.
 */
export function scrubError<T>(
  error: T,
  scrub?: (text: string) => string,
  /** Fields that stay as they are, at any depth. */
  keep: readonly string[] = [],
): T {
  if (!scrub && registry().values.size === 0) return error;
  const clean = scrub ?? scrubSecretValues;
  if (typeof error === "string") return clean(error) as T;
  scrubObject(error, clean, new Set(), new Set(keep));
  return error;
}

function scrubObject(
  target: unknown,
  scrub: (text: string) => string,
  seen: Set<object>,
  keep: ReadonlySet<string>,
): void {
  if (typeof target !== "object" || target === null || seen.has(target)) {
    return;
  }
  seen.add(target);
  // Binary data contains no text to scrub, and it has a field for each byte.
  if (ArrayBuffer.isView(target)) return;
  const fields = target as Record<string, unknown>;
  // V8 can give an error's stack as a getter, so the stack and message are
  // read whatever their kind. Any other getter is skipped, as reading it can
  // run code.
  const keys = new Set(["message", "stack"]);
  for (const [key, descriptor] of Object.entries(
    Object.getOwnPropertyDescriptors(target),
  )) {
    if ("value" in descriptor) keys.add(key);
  }
  for (const key of keys) {
    if (keep.has(key)) continue;
    const value = fields[key];
    if (typeof value !== "string") {
      scrubObject(value, scrub, seen, keep);
      continue;
    }
    const scrubbed = scrub(value);
    if (scrubbed === value) continue;
    try {
      fields[key] = scrubbed;
    } catch {
      // A read-only field is left as it is.
    }
  }
}

/** Forgets every recorded value. For tests. */
export function clearSecretValues(): void {
  registry().values.clear();
  registry().patterns = undefined;
}
