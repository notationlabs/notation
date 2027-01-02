import { setEntry } from "@notation/utils";
import { detailedDiff, diff } from "deep-object-diff";
import { isCredentialMarker } from "./credential";
import { isPlaceholder, mapSensitiveMarkers } from "./sensitive-value";
import type { Schema, SchemaItem, SensitivePath } from "./resource.schema";

/**
 * Stands in for a param whose value is known only once a dependency has been
 * applied. Compared structurally, so it survives a JSON round trip.
 */
export const UNKNOWN_AFTER_APPLY = { $unknown: "after-apply" } as const;

export type UnknownAfterApply = typeof UNKNOWN_AFTER_APPLY;

export const HIDDEN = { $hidden: true } as const;

/** Formats either side of a change, after the original values were compared. */
export function displayValue(item: SchemaItem, value: unknown): unknown {
  // State can have a marker in a param that only some resources of the class
  // fill from a sensitive output.
  return mapSensitiveMarkers(
    mapSensitiveValues(item, value, () => HIDDEN),
    () => HIDDEN,
  );
}

/** Visits the same values in a full param and in a partial diff. */
export function mapSensitiveValues(
  item: SchemaItem,
  value: unknown,
  replace: (value: unknown, path: string[]) => unknown,
): unknown {
  return sensitivePaths(item).reduce((mapped: unknown, { path, except }) => {
    function visit(entry: unknown, at: string[]): unknown {
      if (entry === undefined || entry === null) return entry;
      if (isUnknownAfterApply(entry)) return UNKNOWN_AFTER_APPLY;
      const field = path[at.length];
      if (
        field === undefined ||
        typeof entry !== "object" ||
        // A ref in the config can stand for a whole map. Its own fields are
        // not members of the map.
        isPlaceholder(entry) ||
        // A value that an earlier path, or an earlier call, replaced.
        "$sensitive" in entry ||
        entry === HIDDEN
      ) {
        return replace(entry, at);
      }
      if (Array.isArray(entry)) {
        return entry.map((child, index) =>
          visit(child, [...at, String(index)]),
        );
      }
      const last = at.length === path.length - 1;
      // A diff of a list has the changed indices as object keys.
      return Object.fromEntries(
        Object.entries(entry).map(([key, child]) => [
          key,
          (field === "*" || key === field) && !(last && except?.includes(key))
            ? visit(child, [...at, key])
            : child,
        ]),
      );
    }
    return visit(mapped, []);
  }, value);
}

/** The paths to the values of the field that are sensitive. */
export function sensitivePaths(item: SchemaItem): readonly SensitivePath[] {
  const { sensitive } = item;
  if (!sensitive) return [];
  if (sensitive === true) return [{ path: [] }];
  return Array.isArray(sensitive) ? sensitive : [sensitive as SensitivePath];
}

/** Omits old params whose sensitivity the current schema cannot tell us. */
export function displayParams(
  schema: Schema,
  params: object,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(params).flatMap(([name, value]) => {
      const item = schema[name];
      return item?.propertyType === "param"
        ? [[name, displayValue(item, value)]]
        : [];
    }),
  );
}

export function isUnknownAfterApply(
  value: unknown,
): value is UnknownAfterApply {
  return (
    value !== null &&
    typeof value === "object" &&
    (value as Record<string, unknown>).$unknown === UNKNOWN_AFTER_APPLY.$unknown
  );
}

/**
 * Whether the value is unknown after apply, or holds a value that is, at any
 * depth. A plan marks a value unknown at its own path, so the rest of a map
 * stays visible.
 */
export function containsUnknownAfterApply(value: unknown): boolean {
  if (isUnknownAfterApply(value)) return true;
  if (Array.isArray(value)) return value.some(containsUnknownAfterApply);
  if (value !== null && typeof value === "object") {
    return Object.values(value).some(containsUnknownAfterApply);
  }
  return false;
}

/**
 * A field that forces replacement. `known: false` means the desired value, or
 * part of it, is unknown after apply, so the field may force replacement. In
 * a plan it can also mean that the field changed outside notation, and that
 * deploy replaces the resource only if no unknown param changes.
 */
export type ParamReplaceField = {
  name: string;
  known: boolean;
  requested?: never;
};

/**
 * What forces a replacement: a field, or the user's request with
 * `--replace`, which names no field.
 */
export type ReplaceField =
  ParamReplaceField | { requested: true; known: true; name?: never };

export type ParamsDiffDisplay = {
  added: Record<string, unknown>;
  deleted: Record<string, unknown>;
  updated: Record<string, unknown>;
};

export type ParamsDiff = {
  /** Changed comparable params only. */
  patch: Record<string, unknown>;
  /** Names of changed fields. */
  changed: string[];
  /** Fields that force replacement. */
  replaceFields: ParamReplaceField[];
  /** For plan display. */
  diff: ParamsDiffDisplay;
};

/**
 * Keeps the params that take part in a comparison: `param` items that are
 * neither volatile nor hidden. An `undefined` value counts as absent: state
 * is stored as JSON, which drops it, so keeping it would make an unset
 * optional param look changed on every deploy. A `null` value is kept and
 * compared: it means that the field is known to be unset, and JSON keeps it.
 */
export function toComparableParams(
  schema: Schema,
  values: Record<string, unknown>,
): Record<string, unknown> {
  const comparable: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(schema)) {
    if (!isComparable(item)) continue;
    if (values[key] !== undefined) comparable[key] = values[key];
  }
  return comparable;
}

/**
 * Returns a copy of `values` in which each param that is `undefined` or
 * missing holds the `default` of its schema item, if the item has one.
 */
export function withDefaults(
  schema: Schema,
  values: Record<string, unknown>,
): Record<string, unknown> {
  const filled = { ...values };
  for (const [key, item] of Object.entries(schema)) {
    if (item.propertyType !== "param" || item.default === undefined) continue;
    if (filled[key] === undefined) filled[key] = item.default;
  }
  return filled;
}

/**
 * Compares previous and desired params field by field, and reads the schema
 * to decide which changes no update can apply: a change to an immutable or
 * key param, or any change at all when the resource cannot update. A param
 * with a `default` that either side leaves unset is compared as the default.
 * A read leaves out the fields it did not read, so to compare a read, pass
 * only the fields that both sides hold. Pure: it reads nothing but its
 * arguments, so any engine planning a Notation resource reaches the same
 * answer as the reconciler.
 */
export function diffParams(
  schema: Schema,
  previous: Record<string, unknown>,
  desired: Record<string, unknown>,
  options: { canUpdate: boolean },
): ParamsDiff {
  const previousComparable = toComparableParams(
    schema,
    withDefaults(schema, previous),
  );
  const desiredComparable = toComparableParams(
    schema,
    withDefaults(schema, desired),
  );
  const previousForDiff = nullKindChanges(
    previousComparable,
    desiredComparable,
  ) as Record<string, unknown>;
  const patch = diff(previousForDiff, desiredComparable) as Record<
    string,
    unknown
  >;

  const changed: string[] = [];
  const replaceFields: ParamReplaceField[] = [];
  for (const [name, item] of Object.entries(schema)) {
    if (!isComparable(item)) continue;
    const unknown = containsUnknownAfterApply(desiredComparable[name]);
    if (!unknown && !(name in patch)) continue;

    // A change anywhere inside the value changes the whole field, and the
    // patch carries it whole: cloud APIs replace a field, so a nested diff
    // can't be sent as it is.
    patch[name] = desiredComparable[name];
    changed.push(name);
    if (!options.canUpdate || forcesReplacement(item)) {
      replaceFields.push({ name, known: !unknown });
    }
  }

  return {
    patch,
    changed,
    replaceFields,
    diff: toDisplayDiff(
      schema,
      detailedDiff(previousForDiff, desiredComparable),
    ),
  };
}

/**
 * Copies `previous` with `null` at each path where the two sides differ in a
 * way that `deep-object-diff` misses. It compares objects by their own
 * enumerable keys, so it finds no change between `{}` and `[]`, or between
 * `{ "0": "x" }` and `["x"]`. A Date, Map or Set has no such keys, and the
 * message of an Error is not enumerable, so it also finds two Maps equal,
 * and a Date equal to `{}`. Against `null` it reports the desired value as
 * updated at that path, with nothing added or deleted beneath it.
 *
 * At a path where either side holds a Date, Map, Set or Error, the copy holds
 * the desired value if the two are the same by `sameValue`, so that
 * `deep-object-diff` finds them equal, and `null` if not.
 */
function nullKindChanges(previous: unknown, desired: unknown): unknown {
  if (!isObject(previous) || !isObject(desired)) return previous;
  if (isOpaque(previous) || isOpaque(desired)) {
    return sameValue(previous, desired) ? desired : null;
  }
  if (Array.isArray(previous) !== Array.isArray(desired)) return null;
  const copy: Record<string, unknown> = Array.isArray(previous)
    ? ([...previous] as unknown as Record<string, unknown>)
    : { ...previous };
  for (const [key, entry] of Object.entries(desired)) {
    if (Object.hasOwn(previous, key)) {
      setEntry(
        copy,
        key,
        nullKindChanges((previous as Record<string, unknown>)[key], entry),
      );
    }
  }
  return copy;
}

/** A durable value that `deep-object-diff` can't compare by its keys. */
function isOpaque(value: object): boolean {
  return (
    value instanceof Date ||
    value instanceof Map ||
    value instanceof Set ||
    value instanceof Error
  );
}

/**
 * Whether two durable values are the same. Dates are the same if they have
 * the same instant, and two invalid Dates are the same. Maps and Sets are the
 * same if their members are, in any order; a key or member that is an object
 * is matched by value, as a value read back from state is a new object.
 * Errors are the same if their name, message and enumerable fields are.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!isObject(a) || !isObject(b)) return false;
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date &&
      b instanceof Date &&
      Object.is(a.getTime(), b.getTime())
    );
  }
  if (a instanceof Map || b instanceof Map) {
    return (
      a instanceof Map &&
      b instanceof Map &&
      a.size === b.size &&
      sameMembers([...a], [...b])
    );
  }
  if (a instanceof Set || b instanceof Set) {
    return (
      a instanceof Set &&
      b instanceof Set &&
      a.size === b.size &&
      sameMembers([...a], [...b])
    );
  }
  if (a instanceof Error || b instanceof Error) {
    return (
      a instanceof Error &&
      b instanceof Error &&
      a.name === b.name &&
      a.message === b.message &&
      sameValue({ ...a }, { ...b })
    );
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.hasOwn(b, key) &&
        sameValue(
          (a as Record<string, unknown>)[key],
          (b as Record<string, unknown>)[key],
        ),
    )
  );
}

/** Whether each member of `a` matches a different member of `b`. */
function sameMembers(a: unknown[], b: unknown[]): boolean {
  const unmatched = [...b];
  return a.every((member) => {
    const index = unmatched.findIndex((other) => sameValue(member, other));
    if (index === -1) return false;
    unmatched.splice(index, 1);
    return true;
  });
}

function isObject(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

function isComparable(item: SchemaItem): boolean {
  return item.propertyType === "param" && !item.volatile && !item.hidden;
}

/** A different key names a different resource, so it is never updated. */
export function forcesReplacement(item: SchemaItem): boolean {
  return (
    item.propertyType === "param" &&
    Boolean(item.immutable || item.primaryKey || item.secondaryKey)
  );
}

/**
 * Whether the item is a computed output that only a replace changes: one
 * that is `immutable` or `primaryKey`.
 */
export function isImmutableOutput(item: SchemaItem): boolean {
  return (
    item.propertyType === "computed" &&
    Boolean(item.immutable || item.primaryKey)
  );
}

/** The top-level keys whose values differ between `before` and `after`, sorted. */
export function changedKeys(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  const previous = nullKindChanges(before, after) as Record<string, unknown>;
  return Object.keys(diff(previous, after)).sort();
}

function toDisplayDiff(
  schema: Schema,
  diffResult: {
    added: object;
    deleted: object;
    updated: object;
  },
): ParamsDiffDisplay {
  const display = (fields: object) =>
    toJsonSafe(displayParams(schema, fields)) as Record<string, unknown>;
  return {
    added: display(diffResult.added),
    deleted: display(diffResult.deleted),
    updated: display(diffResult.updated),
  };
}

/**
 * Shows a Date as its ISO timestamp, or as "Invalid Date", a Map as a list of
 * `[key, value]` pairs, a Set as a list, and an Error as its name and message.
 */
function toJsonSafe(value: unknown): unknown {
  if (value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? String(value) : value.toISOString();
  }
  if (value instanceof Map) return [...value].map(toJsonSafe);
  if (value instanceof Set) return [...value].map(toJsonSafe);
  if (value instanceof Error) return String(value);
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(toJsonSafe);
  if (value !== null && typeof value === "object") {
    const safe: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      setEntry(safe, key, toJsonSafe(entry));
    }
    return safe;
  }
  return value;
}

export type ParamChange = {
  field: string;
  before?: unknown;
  after?: unknown;
  beforeFrom: "state" | "cloud";
};

/** Compare the originals, but take both values from the redacted copies. */
export function paramChanges(
  schema: Schema,
  previous: Record<string, unknown>,
  desired: Record<string, unknown>,
  changed: string[],
  beforeFrom: ParamChange["beforeFrom"],
): ParamChange[] {
  const changes: ParamChange[] = [];
  function visit(
    field: string,
    a: unknown,
    b: unknown,
    before: unknown,
    after: unknown,
  ) {
    if (sameValue(a, b) && !containsUnknownAfterApply(b)) return;
    const branch = (value: unknown) =>
      isObject(value) &&
      !isOpaque(value) &&
      !isUnknownAfterApply(value) &&
      !isCredentialMarker(value);
    if (
      before !== HIDDEN &&
      after !== HIDDEN &&
      (a === undefined || branch(a)) &&
      (b === undefined || branch(b)) &&
      (a === undefined ||
        b === undefined ||
        Array.isArray(a) === Array.isArray(b))
    ) {
      const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
      if (keys.size) {
        for (const key of keys) {
          const child = (value: unknown) =>
            isObject(value) && Object.hasOwn(value, key)
              ? (value as Record<string, unknown>)[key]
              : undefined;
          visit(
            field + "." + key,
            child(a),
            child(b),
            child(before),
            child(after),
          );
        }
        return;
      }
    }
    changes.push({
      field,
      beforeFrom,
      ...(a !== undefined
        ? { before: isCredentialMarker(a) ? HIDDEN : toJsonSafe(before) }
        : {}),
      ...(b !== undefined
        ? { after: isCredentialMarker(b) ? HIDDEN : toJsonSafe(after) }
        : {}),
    });
  }
  for (const [name, item] of Object.entries(schema)) {
    if (!changed.includes(name)) continue;
    visit(
      name,
      previous[name],
      desired[name],
      displayValue(item, previous[name]),
      displayValue(item, desired[name]),
    );
  }
  return changes;
}
