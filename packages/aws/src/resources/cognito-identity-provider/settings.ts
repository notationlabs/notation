import { isPlainObject, sameValue } from "@notation/resource";

/**
 * Returns the settings to send with an update that resets each setting that it
 * leaves out. A setting that isn't in the patch keeps its live value, with the
 * members of an object that config doesn't set. A setting in the patch is sent
 * as config has it, because a member that is missing there can be one that
 * config no longer sets.
 */
export function settingsToSend<Settings extends object>(
  names: readonly (keyof Settings)[],
  live: Settings,
  patch: object,
  params: Settings,
): Partial<Settings> {
  const settings: Partial<Settings> = {};
  for (const name of names) {
    const value =
      name in patch ? params[name] : withLiveMembers(params[name], live[name]);
    if (value !== undefined && value !== null) settings[name] = value;
  }
  return settings;
}

/** Adds the live members that config doesn't set to the value of config. */
function withLiveMembers<Value>(sent: Value, live: Value): Value {
  if (sent === undefined || sent === null) return live;
  if (!isPlainObject(sent) || !isPlainObject(live)) return sent;
  const members: Record<string, unknown> = { ...live };
  for (const [name, value] of Object.entries(sent)) {
    members[name] = withLiveMembers(value, members[name]);
  }
  return members as Value;
}

/** Returns the live values of the settings that config sets. */
export function observedSettings<Settings extends object>(
  names: readonly (keyof Settings)[],
  live: Settings,
  params: Settings | undefined,
): Partial<Settings> {
  const settings: Partial<Settings> = {};
  for (const name of names) {
    const sent = params?.[name];
    if (sent === undefined || sent === null) continue;
    // An undefined value would count as a setting that wasn't read.
    settings[name] = (observed(sent, live[name]) ??
      emptyOf(sent)) as Settings[typeof name];
  }
  return settings;
}

/**
 * Returns the live value in the form of config. Cognito adds members that
 * config leaves out, can return a list in another order, and can leave out a
 * value that is off or empty. None of these is a change to what config sets.
 */
function observed(sent: unknown, live: unknown): unknown {
  if (live === undefined || live === null) return isEmpty(sent) ? sent : live;
  if (Array.isArray(sent) && Array.isArray(live)) {
    return sameEntries(sent, live) ? sent : live;
  }
  if (isPlainObject(sent) && isPlainObject(live)) {
    return Object.fromEntries(
      Object.entries(sent).flatMap(([name, value]) => {
        const actual = observed(value, (live as Record<string, unknown>)[name]);
        return actual === undefined || actual === null ? [] : [[name, actual]];
      }),
    );
  }
  return live;
}

const emptyOf = (value: unknown) =>
  Array.isArray(value) ? [] : isPlainObject(value) ? {} : null;

const isEmpty = (value: unknown): boolean =>
  value === false ||
  value === "" ||
  (Array.isArray(value) && value.length === 0) ||
  (isPlainObject(value) && Object.values(value).every(isEmpty));

/** Whether each entry of config matches another live entry, in any order. */
function sameEntries(sent: unknown[], live: unknown[]): boolean {
  const rest = [...live];
  return (
    sent.length === live.length &&
    sent.every((entry) => {
      const index = rest.findIndex((other) =>
        sameValue(entry, observed(entry, other)),
      );
      if (index === -1) return false;
      rest.splice(index, 1);
      return true;
    })
  );
}
