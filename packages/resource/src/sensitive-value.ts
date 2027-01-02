import crypto from "node:crypto";
import { setEntry, sortedJson } from "@notation/utils";
import { isCredentialMarker } from "./credential";
import { isUnknownAfterApply, mapSensitiveValues } from "./diff-params";
import { isDerived, isOutputRef, isPlainObject } from "./output-ref";
import { isOwnPhysicalName } from "./physical-name";
import type { Schema } from "./resource.schema";

/**
 * Stands in state, and in every other record, for a value of a `sensitive`
 * field. Two markers are equal if their values are, so a changed value is
 * still found.
 */
export type SensitiveMarker = { $sensitive: string };

const PREFIX = "scrypt:";

export function isSensitiveMarker(value: unknown): value is SensitiveMarker {
  return (
    isPlainObject(value) &&
    typeof value.$sensitive === "string" &&
    value.$sensitive.startsWith(PREFIX)
  );
}

// A hash takes about 20 ms, because a guess at a short value would otherwise
// be cheap to check. A higher cost would slow down each command of an app
// with a hundred values by several seconds.
const SCRYPT_OPTIONS = { N: 2 ** 13, r: 8, p: 1 };

type Held = { values: Map<string, unknown>; hashes: Map<string, string> };

// Kept in memory only, and on globalThis so that every copy of this package
// in the process finds the same values.
const heldKey = Symbol.for("@notation/resource/sensitive-values");

function held(): Held {
  const holder = globalThis as { [heldKey]?: Held };
  return (holder[heldKey] ??= { values: new Map(), hashes: new Map() });
}

/** Forgets every value, as a new process would. For tests. */
export function clearSensitiveValues(): void {
  held().values.clear();
  held().hashes.clear();
}

// The salt gives two resources, or two entries of a map, different hashes for
// the same value.
function hashValue(salt: readonly string[], value: unknown): SensitiveMarker {
  const { values, hashes } = held();
  const text = sortedJson.encode(value);
  const key = JSON.stringify([salt, text]);
  let hash = hashes.get(key);
  if (!hash) {
    const digest = crypto.scryptSync(
      text,
      JSON.stringify(salt),
      16,
      SCRYPT_OPTIONS,
    );
    hash = PREFIX + digest.toString("hex");
    hashes.set(key, hash);
    values.set(hash, value);
  }
  return { $sensitive: hash };
}

/** The values that are filled in later, or that never hold the value. */
export function isPlaceholder(value: unknown): boolean {
  return (
    isUnknownAfterApply(value) ||
    isCredentialMarker(value) ||
    isOutputRef(value) ||
    isDerived(value) ||
    isOwnPhysicalName(value)
  );
}

function contains(value: unknown, match: (value: unknown) => boolean): boolean {
  if (match(value)) return true;
  if (Array.isArray(value))
    return value.some((entry) => contains(entry, match));
  return (
    isPlainObject(value) &&
    Object.values(value).some((entry) => contains(entry, match))
  );
}

export const containsSensitiveMarker = (value: unknown) =>
  contains(value, isSensitiveMarker);

function hideValue(salt: readonly string[], value: unknown): unknown {
  if (value === undefined || value === null) return value;
  // A value that was hidden in parts, before all of it was known, gets the
  // hash of the whole value.
  const known = revealSensitive(value);
  const keep = (entry: unknown) =>
    isPlaceholder(entry) || isSensitiveMarker(entry);
  if (!contains(known, keep)) return hashValue(salt, known);
  return hideParts(salt, known);
}

function hideParts(salt: readonly string[], value: unknown): unknown {
  if (value === undefined || value === null) return value;
  if (isPlaceholder(value) || isSensitiveMarker(value)) return value;
  if (Array.isArray(value)) {
    return value.map((entry, index) =>
      hideParts([...salt, String(index)], entry),
    );
  }
  if (isPlainObject(value)) {
    const hidden: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      setEntry(hidden, key, hideParts([...salt, key], entry));
    }
    return hidden;
  }
  return hashValue(salt, value);
}

/** What `hideSensitive` needs to know about a resource. */
export type SensitiveSubject = { qualifiedId: string; schema: Schema };

/**
 * Copies the config, params or outputs of a resource, with a marker in place
 * of each sensitive value. The process keeps the values in memory for
 * `revealSensitive`. Hiding a copy again changes nothing.
 *
 * A key keeps its value, because deploy can't find or delete a resource
 * without its key.
 */
export function hideSensitive<T extends object>(
  { qualifiedId, schema }: SensitiveSubject,
  values: T,
): T {
  const hidden = { ...values } as Record<string, unknown>;
  for (const [name, item] of Object.entries(schema)) {
    if (!item.sensitive || hidden[name] === undefined) continue;
    if (item.propertyType === "credential" || isKey(item)) continue;
    hidden[name] = mapSensitiveValues(item, hidden[name], (value, path) =>
      hideValue([qualifiedId, name, ...path], value),
    );
  }
  return hidden as T;
}

function isKey(item: Schema[string]): boolean {
  return Boolean(
    ("primaryKey" in item && item.primaryKey) ||
    ("secondaryKey" in item && item.secondaryKey),
  );
}

/** Copies a value, with the result of `onMarker` in place of each marker. */
export function mapSensitiveMarkers<T>(
  value: T,
  onMarker: (marker: SensitiveMarker) => unknown,
): T {
  const visit = (entry: unknown): unknown => {
    if (isSensitiveMarker(entry)) return onMarker(entry);
    if (Array.isArray(entry)) return entry.map(visit);
    if (!isPlainObject(entry)) return entry;
    const copy: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(entry)) {
      setEntry(copy, key, visit(child));
    }
    return copy;
  };
  return (containsSensitiveMarker(value) ? visit(value) : value) as T;
}

/**
 * Copies a value, with the value in memory in place of each marker. A marker
 * whose value this process never had is passed to `onMissing`, and stays in
 * the copy by default.
 */
export function revealSensitive<T>(
  value: T,
  onMissing: (marker: SensitiveMarker) => unknown = (marker) => marker,
): T {
  const { values } = held();
  return mapSensitiveMarkers(value, (marker) =>
    values.has(marker.$sensitive)
      ? values.get(marker.$sensitive)
      : onMissing(marker),
  );
}

/** Whether `value` has a marker whose value this process never had. */
export function lacksSensitiveValue(value: unknown): boolean {
  return containsSensitiveMarker(revealSensitive(value));
}

/**
 * Code read a sensitive output that state has only as a marker. The engine
 * catches it, gets the value from the code or the provider, and runs the code
 * again.
 */
export class MissingSensitiveValue extends Error {
  constructor(
    readonly resource: { id: string },
    readonly output: string,
  ) {
    super(
      `State has only a hash of ${output} of ${resource.id}, and its value is in neither the code nor what the provider returns`,
    );
    this.name = "MissingSensitiveValue";
  }
}

/** Reveals one output of `resource`, or throws `MissingSensitiveValue`. */
export function revealOutput<T>(
  resource: { id: string },
  output: string,
  value: T,
): T {
  return revealSensitive(value, () => {
    throw new MissingSensitiveValue(resource, output);
  });
}
