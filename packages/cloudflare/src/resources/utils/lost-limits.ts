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

const isAbsent = (value: unknown) => value === undefined || value === null;

const caseInsensitive = ["email", "domain", "country_code"];

/**
 * Returns the value without the empty members that Cloudflare adds to a rule,
 * and with each IP address, email, domain and country in a single form.
 */
function canonical(value: unknown): unknown {
  if (typeof value === "string") return storedIpRange(value) ?? value;
  if (Array.isArray(value)) return value.map(canonical);
  if (!isSettings(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, member]) => member != null && member !== "")
      .map(([name, member]) => [
        name,
        typeof member === "string" && caseInsensitive.includes(name)
          ? member.toLowerCase()
          : canonical(member),
      ]),
  );
}

/** Whether both are the same limit, also if config writes it in another way. */
const isSame = (a: unknown, b: unknown) =>
  isDeepStrictEqual(canonical(a), canonical(b));

const has = (list: unknown, entry: unknown) =>
  Array.isArray(list) && list.some((other) => isSame(other, entry));

/**
 * What an outside value that isn't in config does.
 *
 * - `limit` gives less access. Plan doesn't show it, and an update refuses to
 *   remove it.
 * - `looser` gives more access. Plan shows it, and an update removes it.
 * - `unclear` can do either. Plan shows it, and an update refuses to remove it.
 */
export type LimitKind = "limit" | "looser" | "unclear";

/** The settings that can limit access. */
export type Limits<P> = {
  names: (keyof P & string)[];
  /** The lists of which each entry is a limit, such as a rule to exclude. */
  lists?: string[];
  /**
   * Returns the kind of a value, or of an entry of `lists`. It receives an
   * object before its members. Without this, each value is a `limit`.
   */
  kindOf?: (path: string, value: unknown, params: Partial<P>) => LimitKind;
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
  { names, lists = [], kindOf = () => "limit" }: Limits<P>,
): O {
  if (!params) return output;
  const own = (path: string, from: unknown, to: unknown): unknown => {
    // Cloudflare fills in members, such as `false`, next to those of a limit.
    if (isEmpty(from))
      return to === undefined && path.includes(".") ? to : from;
    if (isSame(from, to) || kindOf(path, from, params) !== "limit") return from;
    if (Array.isArray(from) && lists.includes(path)) {
      const known = from.filter(
        (entry) => has(to, entry) || kindOf(path, entry, params) !== "limit",
      );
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
    return isAbsent(to) ? to : from;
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
  { names, lists = [], kindOf = () => "limit" }: Limits<P>,
): string[] {
  const find = (
    path: string,
    from: unknown,
    to: unknown,
    last: unknown,
  ): string[] => {
    if (isEmpty(from) || isSame(from, to)) return [];
    if (kindOf(path, from, params) === "looser") return [];
    if (Array.isArray(from) && lists.includes(path)) {
      const isKnown = from.every(
        (entry) =>
          has(to, entry) ||
          has(last, entry) ||
          kindOf(path, entry, params) === "looser",
      );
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
    return isAbsent(to) && !isSame(from, last) ? [path] : [];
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
  // because the update still has to remove it. A single value that isn't the
  // recorded one comes from someone else.
  const last = Object.fromEntries(
    Object.keys(patch).map((name) => [name, (state as Settings)[name]]),
  );
  const live = read({ ...params, ...last }) as Settings;
  const removed = Object.entries(last).filter(
    ([name, value]) =>
      typeof live[name] === "object" || isSame(live[name], value),
  );
  const found = read({
    ...params,
    ...Object.fromEntries(removed),
  }) as Settings;
  const isUpToDate = Object.keys(wanted).every((name) =>
    // No read returns this param, so only the patch tells if it has changed.
    name in found
      ? (isEmpty(found[name]) && isEmpty(wanted[name])) ||
        isDeepStrictEqual(found[name], wanted[name])
      : !(name in patch),
  );
  if (isUpToDate) return true;
  throw new Error(
    `${resource} has settings that your code doesn't have: ${names.join(", ")}. Someone else might have set them, and an update would remove them, which could give more access. Add them to your code if the resource has such a setting, or remove them in the Cloudflare dashboard. Then deploy again.`,
  );
}
