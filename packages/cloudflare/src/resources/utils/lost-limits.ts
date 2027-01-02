import { isLateState } from "@notation/resource";
import { isDeepStrictEqual } from "node:util";
import { storedIpRange } from "src/resources/access/ip-range";

// Cloudflare replaces these objects as a whole, so an update removes what the
// request leaves out. Plan doesn't always show that.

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

/** The settings that can limit access. */
export type Limits<P> = {
  names: (keyof P & string)[];
  /** The lists of which each entry is a limit, such as a rule to exclude. */
  lists?: string[];
  /**
   * Whether a value, or an entry of `lists`, clearly gives more access than
   * having none. An update removes it. It receives an object before its members.
   */
  isLooser?: (path: string, value: unknown, params: Partial<P>) => boolean;
};

/**
 * Returns the names of the settings that an update would remove, although the
 * code never had them. Someone else has made them, and they can limit access.
 *
 * The code has just removed a setting if `patch` names its param, and it is in
 * `state`. Neither is enough alone. After an update that failed, `patch` also
 * names params that the code never had. `state` comes from a read, and if that
 * was later than the last write, it can have what someone else has set. So a late
 * state doesn't count.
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
      const isKnown = from.every(
        (entry) =>
          has(to, entry) || has(last, entry) || isLooser?.(path, entry, params),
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
      name in patch && !isLateState(state)
        ? (state as Settings)[name]
        : undefined,
    ),
  );
}

/** Throws if an update would remove the settings in `names`. */
export function refuseLostSettings(resource: string, names: string[]): void {
  if (names.length === 0) return;
  throw new Error(
    `${resource} has settings that your code doesn't have: ${names.join(", ")}. Someone else might have set them to limit access, and an update would remove them. Add them to your code if the resource has such a setting, or remove them in the Cloudflare dashboard. Then deploy again.`,
  );
}
