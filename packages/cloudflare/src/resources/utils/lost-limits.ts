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
  (typeof value === "object" && Object.values(value).every(isEmpty));

/**
 * Returns the names of the settings that an update would remove, although the
 * code never had them. Someone else has made them, and they can limit access.
 *
 * `state` is the output that deploy recorded. Each update stops if the live
 * resource has such a setting, so the state only has settings that the code had,
 * or that Cloudflare added to the create.
 */
export function lostSettings<P extends object>(
  live: Partial<Record<keyof P, unknown>>,
  params: P,
  state: object,
  names: (keyof P & string)[],
  /** The lists of which each entry is a limit, such as a rule to exclude. */
  limitLists: string[] = [],
): string[] {
  const find = (path: string, from: unknown, to: unknown, last: unknown) => {
    if (isEmpty(from) || isDeepStrictEqual(from, to)) return [];
    if (Array.isArray(from) && limitLists.includes(path)) {
      const has = (list: unknown, entry: unknown) =>
        Array.isArray(list) &&
        list.some((other) => isDeepStrictEqual(other, entry));
      return from.every((entry) => has(to, entry) || has(last, entry))
        ? []
        : [path];
    }
    if (isSettings(from)) {
      return Object.keys(from).flatMap((name): string[] =>
        find(
          `${path}.${name}`,
          from[name],
          isSettings(to) ? to[name] : undefined,
          isSettings(last) ? last[name] : undefined,
        ),
      );
    }
    return isEmpty(to) && !isDeepStrictEqual(from, last) ? [path] : [];
  };
  return names.flatMap((name) =>
    find(name, live[name], params[name], (state as Settings)[name]),
  );
}

/** Throws if an update would remove the settings in `names`. */
export function refuseLostSettings(resource: string, names: string[]): void {
  if (names.length === 0) return;
  throw new Error(
    `${resource} has settings that your code doesn't have: ${names.join(", ")}. Someone else might have set them, and an update would remove them, which could give more access. Add them to your code, or remove them in the Cloudflare dashboard. Then deploy again.`,
  );
}
