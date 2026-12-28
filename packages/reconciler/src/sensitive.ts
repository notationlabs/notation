import {
  isCredentialMarker,
  isUnknownAfterApply,
  mapSensitiveValues,
  type Schema,
} from "@notation/resource";
import { SCRUBBED, scrubSecretValues } from "@notation/utils";

const SHORT_VALUE = 8;

// A short value such as "1" is part of many words and numbers, and the
// message would be unreadable without them.
function wholeWord(value: string): RegExp {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, "g");
}

/**
 * Removes values that a provider echoes in a diagnostic. Keep these local
 * to the call. An environment variable as short as "1" would otherwise
 * obscure unrelated errors for the rest of the process.
 */
export function messageScrubber(
  schema: Schema,
  ...records: (Record<string, unknown> | undefined | null)[]
) {
  const patterns = new Set<string>();
  const seen = new WeakSet<object>();
  function collect(value: unknown): void {
    if (value == null || value === "") return;
    if (isCredentialMarker(value) || isUnknownAfterApply(value)) return;
    if (typeof value === "object") {
      if (seen.has(value)) return;
      seen.add(value);
    }
    if (value instanceof Map || value instanceof Set) {
      for (const entry of value) collect(entry);
    } else if (value instanceof Date || value instanceof Error) {
      collect(String(value));
    } else if (typeof value === "object") {
      Object.values(value).forEach(collect);
    } else {
      const text = String(value);
      patterns.add(text);
      patterns.add(JSON.stringify(text).slice(1, -1));
      patterns.add(Buffer.from(text).toString("base64"));
    }
  }
  for (const [name, item] of Object.entries(schema)) {
    if (!item.sensitive) continue;
    for (const record of records) {
      mapSensitiveValues(item, record?.[name], collect);
    }
  }
  const ordered = [...patterns].sort((a, b) => b.length - a.length);
  return (message: string) => {
    let safe = scrubSecretValues(message);
    for (const pattern of ordered) {
      safe =
        pattern.length < SHORT_VALUE
          ? safe.replace(wholeWord(pattern), SCRUBBED)
          : safe.replaceAll(pattern, SCRUBBED);
    }
    return safe;
  };
}

/** Plan also prints the failure after it has printed the operation event. */
export function scrubFailure(error: unknown, scrub: (text: string) => string) {
  if (!(error instanceof Error)) {
    const message = String(error);
    const safe = scrub(message);
    return safe === message ? error : safe;
  }
  const message = scrub(error.message);
  const name = scrub(error.name);
  if (message === error.message && name === error.name) return error;
  const safe = new Error(message);
  safe.name = name;
  return safe;
}
