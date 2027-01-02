import { setEntry } from "@notation/utils";

/**
 * Returns an object from a read with the secrets of the config at the `paths`,
 * such as `scim.token`. Cloudflare hides or leaves out a secret, so deploy can't
 * notice one that was changed outside deploy.
 */
export function withSecrets<T>(read: T, config: unknown, paths: string[]): T {
  return paths.reduce<unknown>(
    (value, path) => withSecret(value, config, path.split(".")),
    read,
  ) as T;
}

function withSecret(
  value: unknown,
  config: unknown,
  [name, ...rest]: string[],
): unknown {
  if (!isRecord(value) || name === undefined) return value;
  const given = isRecord(config) ? config[name] : undefined;
  if (rest.length) {
    return name in value
      ? { ...value, [name]: withSecret(value[name], given, rest) }
      : value;
  }
  const { [name]: _hidden, ...others } = value;
  if (given !== undefined) setEntry(others, name, given);
  return others;
}

/**
 * Returns an object for an update, and throws if a secret in it has no value.
 * Deploy leaves out a credential that didn't change. Cloudflare replaces the
 * whole object, so the update could remove the secret.
 */
export function checkedSecrets<T>(config: T, paths: string[]): T {
  for (const path of paths) {
    const names = path.split(".");
    const name = names.pop()!;
    const parent = names.reduce<unknown>(
      (value, name) => (isRecord(value) ? value[name] : undefined),
      config,
    );
    if (!isRecord(parent) || !Object.hasOwn(parent, name)) continue;
    const secret = parent[name];
    const values = isRecord(secret) ? Object.values(secret) : [secret];
    if (values.includes(undefined)) throw missing(path);
  }
  return config;
}

const missing = (path: string) =>
  new Error(
    `The update needs the value of ${path}, which is undefined. If it is a credential of another resource, deploy has its value only in the deploy that issues it, so issue a new one and deploy again. Otherwise, set the value, or leave ${path} out of the config.`,
  );

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
