import type * as v from "valibot";

// Cloudflare adds members to some objects that config didn't set, such as
// `null` or `false`. These functions compare such an object with config by the
// schema of its param.

type Settings = Record<string, unknown>;

/** The parts of an object or list schema that these functions use. */
type Shape = {
  entries?: Record<string, Shape>;
  item?: Shape;
  wrapped?: Shape;
};

const isSettings = (value: unknown): value is Settings =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const unwrap = (schema: Shape): Shape =>
  schema.wrapped ? unwrap(schema.wrapped) : schema;

/** Whether the value means the same as a setting that isn't there. */
function isUnset(value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 0;
  if (isSettings(value)) return Object.values(value).every(isUnset);
  return value == null || value === false || value === "";
}

/**
 * Returns a live object in the form that config has. It leaves out the members
 * that the schema doesn't have, and those that are unset in both. Returns
 * `undefined` if nothing is left.
 */
export function readSettings<S extends v.GenericSchema>(
  schema: S,
  live: unknown,
  desired?: unknown,
): v.InferOutput<S> | undefined {
  return read(schema as Shape, live, desired);
}

function read(schema: Shape, live: unknown, desired: unknown): unknown {
  const { entries, item } = unwrap(schema);
  if (isUnset(live)) return isUnset(desired) ? desired : undefined;
  if (item && Array.isArray(live)) {
    return live.map(
      (entry, index) =>
        read(
          item,
          entry,
          Array.isArray(desired) ? desired[index] : undefined,
        ) ?? entry,
    );
  }
  if (!entries || !isSettings(live)) return live;
  const wanted = isSettings(desired) ? desired : {};
  const known = Object.entries(entries)
    .map(([name, entry]) => [name, read(entry, live[name], wanted[name])])
    .filter(([, value]) => value !== undefined);
  return known.length ? Object.fromEntries(known) : undefined;
}

/**
 * Returns the live members that the schema doesn't have, at any depth outside a
 * list. They can hold secrets, so never return them from a read.
 */
export function unmanagedSettings(
  schema: v.GenericSchema,
  live: unknown,
): Settings {
  return unmanaged(schema as Shape, live);
}

function unmanaged(schema: Shape, live: unknown): Settings {
  const { entries } = unwrap(schema);
  if (!entries || !isSettings(live)) return {};
  const found: Settings = {};
  for (const [name, value] of Object.entries(live)) {
    if (value == null) continue;
    if (!Object.hasOwn(entries, name)) {
      found[name] = value;
      continue;
    }
    const inner = unmanaged(entries[name]!, value);
    if (Object.keys(inner).length) found[name] = inner;
  }
  return found;
}

/**
 * Adds the unmanaged members to the settings of an update. It leaves out those
 * inside an object that config no longer has.
 */
export function withUnmanaged(
  schema: v.GenericSchema,
  config: object = {},
  rest: Settings,
): Settings {
  return merge(schema as Shape, config as Settings, rest);
}

function merge(schema: Shape, config: Settings, rest: Settings): Settings {
  const entries = unwrap(schema).entries ?? {};
  const merged = { ...config };
  for (const [name, value] of Object.entries(rest)) {
    if (!Object.hasOwn(entries, name)) {
      merged[name] = value;
    } else if (isSettings(merged[name]) && isSettings(value)) {
      merged[name] = merge(entries[name]!, merged[name], value);
    }
  }
  return merged;
}

/**
 * Returns the names of the unmanaged members that an update doesn't send back,
 * because they are inside an object that config doesn't have.
 */
export function lostUnmanaged(
  rest: Settings,
  sent: Settings,
  path: string,
): string[] {
  return Object.entries(rest).flatMap(([name, value]) => {
    if (isUnset(value)) return [];
    const inner = `${path}.${name}`;
    if (!Object.hasOwn(sent, name)) {
      return isSettings(value) ? lostUnmanaged(value, {}, inner) : [inner];
    }
    return isSettings(value) && isSettings(sent[name])
      ? lostUnmanaged(value, sent[name], inner)
      : [];
  });
}
