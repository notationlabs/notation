import { isPlainObject, isUnknownAfterApply } from "@notation/resource";

/**
 * Returns the path of the first member that `previous` sets and `desired`
 * leaves out, such as `VpcConfig.SubnetIds`. A service that keeps what an update
 * leaves out would keep its value, although config no longer shows it. Lists
 * are compared as a whole, so an entry that is missing doesn't count.
 */
export function removedMember(
  previous: unknown,
  desired: unknown,
  path = "",
): string | undefined {
  if (previous === undefined || previous === null) return undefined;
  if (isUnknownAfterApply(desired)) return undefined;
  if (desired === undefined || desired === null) return path;
  if (!isPlainObject(previous) || !isPlainObject(desired)) return undefined;
  for (const [name, value] of Object.entries(previous)) {
    const removed = removedMember(
      value,
      desired[name],
      path ? `${path}.${name}` : name,
    );
    if (removed !== undefined) return removed;
  }
  return undefined;
}
