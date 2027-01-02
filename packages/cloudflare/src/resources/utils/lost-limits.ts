import { isDeepStrictEqual } from "node:util";
import { storedIpRange } from "src/resources/access/ip-range";

// Cloudflare replaces these objects as a whole, so an update removes what the
// request leaves out. Plan doesn't show that for a setting that isn't in code.

type Settings = Record<string, unknown>;

const isSettings = (value: unknown): value is Settings =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isEmpty = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === false ||
  value === "" ||
  // A rule such as `{ certificate: {} }` is a limit, although it has no values.
  (Array.isArray(value)
    ? value.length === 0
    : typeof value === "object" && Object.values(value).every(isEmpty));

/**
 * Whether the code doesn't have the setting. An explicit `false` inside a param
 * is a setting of the code. The `false` of a whole param can be its default, so
 * it doesn't tell.
 */
const isAbsent = (value: unknown, path: string) =>
  value === false ? !path.includes(".") : isEmpty(value);

/**
 * Returns the value without the empty members that Cloudflare adds to a rule,
 * and with each IP address as Cloudflare stores it.
 */
function canonical(value: unknown, keepsCase = false): unknown {
  if (typeof value === "string") {
    return storedIpRange(value) ?? (keepsCase ? value : value.toLowerCase());
  }
  if (Array.isArray(value)) {
    return value.map((entry) => canonical(entry, keepsCase));
  }
  if (!isSettings(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, member]) => member != null && member !== "")
      .map(([name, member]) => [name, canonical(member, keepsCase)]),
  );
}

/** Whether both are the same limit, also if config writes it in another way. */
const isSame = (a: unknown, b: unknown) =>
  isDeepStrictEqual(canonical(a), canonical(b));

const has = (list: unknown, entry: unknown) =>
  Array.isArray(list) && list.some((other) => isSame(other, entry));

/** The limits of a resource. */
export type Limits<P> = {
  names: (keyof P & string)[];
  /** The lists of which each entry is a limit, such as a rule to exclude. */
  lists?: string[];
  /**
   * Whether a value gives more access than having no value. It isn't a limit,
   * so plan shows it and an update removes it.
   */
  isLooser?: (path: string, value: unknown, params: Partial<P>) => boolean;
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
  { names, lists = [], isLooser }: Limits<P>,
): O {
  if (!params) return output;
  const own = (path: string, from: unknown, to: unknown): unknown => {
    // Cloudflare fills in members, such as `false`, next to those of a limit.
    if (isEmpty(from))
      return to === undefined && path.includes(".") ? to : from;
    if (isSame(from, to) || isLooser?.(path, from, params)) return from;
    if (Array.isArray(from) && lists.includes(path)) {
      const known = from.filter((entry) => has(to, entry));
      return known.length || to !== undefined || !path.includes(".")
        ? known
        : undefined;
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
    return isAbsent(to, path) ? to : from;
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
  { names, lists = [], isLooser }: Limits<P>,
): string[] {
  const find = (
    path: string,
    from: unknown,
    to: unknown,
    last: unknown,
  ): string[] => {
    if (isEmpty(from) || isSame(from, to)) return [];
    if (isLooser?.(path, from, params)) return [];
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
    return isAbsent(to, path) && !isSame(from, last) ? [path] : [];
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

/**
 * Throws if an update would remove the settings in `names`. Returns whether the
 * update has nothing to do, because the resource already has all that the code
 * says. After a refused update, deploy calls `update` again, also if the user
 * goes back to the old code.
 */
export function refuseLostSettings<P extends object>(
  resource: string,
  names: string[],
  /** Returns what a read of the live resource returns for the params. */
  read: (params: P) => object,
  { patch, params, state }: { patch: object; params: P; state: object },
): boolean {
  if (names.length === 0) return false;
  // `params` lacks the default of a setting that the code leaves out, but
  // `patch` has it.
  const wanted = Object.fromEntries(
    Object.entries({ ...patch, ...params }).map(([name, value]) => [
      name,
      value ?? (patch as Settings)[name],
    ]),
  );
  // A setting that the code has just removed must not be left out of the read,
  // because the update still has to remove it.
  const last = Object.fromEntries(
    Object.keys(patch).map((name) => [name, (state as Settings)[name]]),
  );
  const found = read({ ...params, ...last }) as Settings;
  const isUpToDate = Object.keys(wanted).every(
    (name) =>
      (isEmpty(found[name]) && isEmpty(wanted[name])) ||
      isDeepStrictEqual(
        canonical(found[name], true),
        canonical(wanted[name], true),
      ),
  );
  if (isUpToDate) return true;
  throw new Error(
    `${resource} has settings that your code doesn't have: ${names.join(", ")}. Someone else might have set them, and an update would remove them, which could give more access. Add them to your code if the resource has such a setting, or remove them in the Cloudflare dashboard. Then deploy again.`,
  );
}
