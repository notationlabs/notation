import { isPlainObject, sameValue } from "@notation/resource";

/**
 * Returns a read with the lists at `paths` in the order of the config, for lists
 * whose order has no meaning to the service. A list that has other entries than
 * the config, or an entry a different number of times, stays as it was read.
 *
 * A path names a member of an object with a dot, such as `VpcConfig.SubnetIds`.
 */
export function inConfigOrder<T extends object>(
  read: T,
  config: object | undefined,
  paths: string[],
): T {
  return paths.reduce<unknown>(
    (rest, path) => ordered(rest, config, path.split(".")),
    read,
  ) as T;
}

function ordered(
  read: unknown,
  config: unknown,
  [name, ...rest]: string[],
): unknown {
  if (name === undefined) return sameEntries(read, config) ? config : read;
  if (!isPlainObject(read) || !isPlainObject(config)) return read;
  if (!Object.hasOwn(read, name) || !Object.hasOwn(config, name)) return read;
  return { ...read, [name]: ordered(read[name], config[name], rest) };
}

function sameEntries(read: unknown, config: unknown): boolean {
  if (!Array.isArray(read) || !Array.isArray(config)) return false;
  const unmatched = [...read];
  return (
    read.length === config.length &&
    config.every((entry) => {
      const index = unmatched.findIndex((other) => sameValue(other, entry));
      if (index !== -1) unmatched.splice(index, 1);
      return index !== -1;
    })
  );
}
