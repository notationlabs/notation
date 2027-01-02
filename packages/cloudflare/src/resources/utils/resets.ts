import { isEmpty } from "./lost-limits";

/**
 * Throws if an update would reset one of the settings, because it can't send
 * them. `settings` has the values of each one: in the config, and at Cloudflare
 * if a read returns it.
 */
export function refuseResets(
  resource: string,
  settings: Record<string, unknown[]>,
): void {
  const name = Object.keys(settings).find((name) =>
    settings[name]!.some((value) => !isEmpty(value)),
  );
  if (name === undefined) return;
  throw new Error(
    `Cloudflare would reset ${name} of this ${resource} with this update, and Notation can't send it. Declare another ${resource} with the new values, deploy, and then remove this one.`,
  );
}
