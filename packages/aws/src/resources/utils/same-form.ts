import { isPlainObject, sameValue } from "@notation/resource";
import { canonical } from "src/resources/utils/live-form";

/** No list here means something by its order. */
const ORDERED = new Set<string>();

/**
 * Returns the live value of a param, or the value of the config if both mean
 * the same: lists can have another order, and a value that is off or empty can
 * be left out. Unlike `observedSettings`, it keeps a live member that config
 * doesn't set, so that deploy notices a condition that someone added. Use it
 * only if the service adds no defaults of its own.
 */
export function inConfigForm<T>(
  config: T | undefined,
  live: unknown,
): T | null | undefined {
  if (config === undefined || config === null) return undefined;
  const actual = withoutEmpty(live);
  const same = sameValue(
    canonical(withoutEmpty(config), ORDERED),
    canonical(actual, ORDERED),
  );
  if (same) return config;
  return actual === undefined ? null : (live as T);
}

function withoutEmpty(value: unknown): unknown {
  if (value === null || value === false || value === "") return undefined;
  if (Array.isArray(value)) {
    return value.length === 0
      ? undefined
      : value.map((entry) => withoutEmpty(entry) ?? entry);
  }
  if (!isPlainObject(value)) return value;
  const members = Object.entries(value).flatMap(([name, member]) => {
    const kept = withoutEmpty(member);
    return kept === undefined ? [] : [[name, kept]];
  });
  return members.length === 0 ? undefined : Object.fromEntries(members);
}
