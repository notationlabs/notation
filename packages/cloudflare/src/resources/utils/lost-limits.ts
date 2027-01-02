import { isDeepStrictEqual } from "node:util";

// Cloudflare replaces these objects as a whole, so an update removes what the
// request leaves out. Plan doesn't show that for a setting that isn't in code.

type Settings = Record<string, unknown>;

const isSettings = (value: unknown): value is Settings =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isEmpty = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === false ||
  value === "" ||
  // A rule such as `{ certificate: {} }` is a limit, although it has no values.
  (Array.isArray(value)
    ? value.length === 0
    : typeof value === "object" && Object.values(value).every(isEmpty));

/** Leaves out the empty members that Cloudflare adds to a rule. */
function withoutEmpty(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutEmpty);
  if (!isSettings(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, member]) => member != null && member !== "")
      .map(([name, member]) => [name, withoutEmpty(member)]),
  );
}

const isSame = (a: unknown, b: unknown) =>
  isDeepStrictEqual(withoutEmpty(a), withoutEmpty(b));

const has = (list: unknown, entry: unknown) =>
  Array.isArray(list) && list.some((other) => isSame(other, entry));

/** The limits of a resource. */
export type Limits<P> = {
  names: (keyof P & string)[];
  /** The lists of which each entry is a limit, such as a rule to exclude. */
  lists?: string[];
};

/**
 * Returns what a read found, without the limits that `params` don't have. So the
 * recorded state only has limits that the code had, also if deploy records a
 * later read, such as after a destroy that failed. Plan doesn't show such a
 * limit, and `lostSettings` finds it before an update.
 */
export function ownSettings<O extends object, P extends object>(
  output: O,
  params: P | undefined,
  { names, lists = [] }: Limits<P>,
): O {
  if (!params) return output;
  const own = (path: string, from: unknown, to: unknown): unknown => {
    if (isEmpty(from) || isSame(from, to)) return from;
    if (Array.isArray(from) && lists.includes(path)) {
      return from.filter((entry) => has(to, entry));
    }
    if (isSettings(from)) {
      const members = Object.entries(from)
        .map(([name, member]) => [
          name,
          own(`${path}.${name}`, member, isSettings(to) ? to[name] : undefined),
        ])
        .filter(([, member]) => member !== undefined);
      return members.length || to !== undefined
        ? Object.fromEntries(members)
        : undefined;
    }
    return isEmpty(to) ? to : from;
  };
  const found = output as Settings;
  return {
    ...output,
    ...Object.fromEntries(
      names
        .filter((name) => name in found)
        .map((name) => [name, own(name, found[name], params[name])]),
    ),
  };
}

/**
 * Returns the names of the settings that an update would remove, although the
 * code never had them. Someone else has made them, and they can limit access.
 *
 * The code has just removed a setting if `patch` names its param, and it is in
 * `state`, which has only the limits that the code had. See `ownSettings`.
 * `patch` alone can't tell, because after an update that failed it also names
 * the params that the code never had.
 */
export function lostSettings<P extends object>(
  live: Partial<Record<keyof P, unknown>>,
  { patch, params, state }: { patch: object; params: P; state: object },
  { names, lists = [] }: Limits<P>,
): string[] {
  const find = (
    path: string,
    from: unknown,
    to: unknown,
    last: unknown,
  ): string[] => {
    if (isEmpty(from) || isSame(from, to)) return [];
    if (Array.isArray(from) && lists.includes(path)) {
      const isKnown = from.every((entry) => has(to, entry) || has(last, entry));
      return isKnown ? [] : [path];
    }
    if (isSettings(from)) {
      return Object.keys(from).flatMap((name) =>
        find(
          `${path}.${name}`,
          from[name],
          isSettings(to) ? to[name] : undefined,
          isSettings(last) ? last[name] : undefined,
        ),
      );
    }
    return isEmpty(to) && !isSame(from, last) ? [path] : [];
  };
  return names.flatMap((name) =>
    find(
      name,
      live[name],
      params[name],
      name in patch ? (state as Settings)[name] : undefined,
    ),
  );
}

/** Throws if an update would remove the settings in `names`. */
export function refuseLostSettings(resource: string, names: string[]): void {
  if (names.length === 0) return;
  throw new Error(
    `${resource} has settings that your code doesn't have: ${names.join(", ")}. Someone else might have set them, and an update would remove them, which could give more access. Add them to your code, or remove them in the Cloudflare dashboard. Then deploy again.`,
  );
}
