import { hideSentBack } from "./hide-sent-back";

/**
 * Returns the settings that the config leaves out and that the provider has a value for,
 * so that an update can send them back instead of removing them. `patch` names
 * each setting that the last deploy had or might have set. The config has
 * removed such a setting, so the update removes it too.
 *
 * Leaves out empty values, which many calls refuse. The provider doesn't accept the
 * two settings of an `exclusive` pair together, so this leaves out the one that the
 * config doesn't have. If the config has neither, it leaves out the second, or
 * both if the config has just removed one of them.
 *
 * `accepted` names the other setting, and the values of it, with which the
 * provider accepts a setting. This leaves out a setting that it doesn't accept.
 */
export function unsetSettings<P extends object>(
  patch: object,
  params: P,
  current: Partial<Record<keyof P, unknown>>,
  names: (keyof P & string)[],
  exclusive: [keyof P & string, keyof P & string][] = [],
  accepted: { [Name in keyof P]?: [other: keyof P, values: unknown[]] } = {},
): Partial<P> {
  const settings: Partial<P> = {};
  for (const name of names) {
    if (name in patch || params[name] !== undefined) continue;
    const [other, values] = accepted[name] ?? [];
    if (other && !values?.includes(params[other] ?? current[other])) continue;
    const value = current[name];
    if (!isEmpty(value)) settings[name] = value as P[typeof name];
  }
  // The provider can derive a setting from its partner. So if the config has just removed
  // a partner that the provider still has, the setting goes with it.
  const excludes = (name: keyof P & string) =>
    params[name] !== undefined || (name in patch && !isEmpty(current[name]));
  for (const [first, second] of exclusive) {
    if (excludes(second)) delete settings[first];
    if (excludes(first) || first in settings) delete settings[second];
  }
  return settings;
}

function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  return (
    typeof value === "object" &&
    !(value instanceof Date) &&
    Object.values(value).every((member) => member === undefined)
  );
}

/**
 * Names the settings that an update has sent back in the error of that update,
 * because the config doesn't show them. Hides their values.
 */
export function explainUnsetSettings<T>(error: T, settings: object): T {
  const names = Object.keys(settings);
  const safe = hideSentBack(error, settings);
  if (names.length && safe instanceof Error) {
    safe.message += ` The update also sent the current value of ${names.join(", ")}, which the config leaves out. If the provider refuses that value, set it in the config.`;
  }
  return safe;
}
