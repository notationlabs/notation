import { isUnknownAfterApply, sameValue } from "@notation/resource";

/** Checks a change of a param that only a new group can have. */
export function rejectGroupChange(
  kind: string,
  name: string,
  fixed: string[],
  previous: object,
  desired: object | undefined,
  { replace }: { replace: boolean },
): string | undefined {
  if (!desired || !replace) return undefined;
  const value = (params: object, field: string) =>
    (params as Record<string, unknown>)[field];
  if (!sameValue(value(previous, name), value(desired, name))) return undefined;
  const changed = fixed.filter(
    (field) =>
      !isUnknownAfterApply(value(desired, field)) &&
      !sameValue(value(previous, field), value(desired, field)),
  );
  return changed.length === 0
    ? undefined
    : `RDS can't change ${changed.join(" or ")} of the ${kind} ${value(previous, name)}. Change ${name} too, so that deploy creates the new group before it deletes the old one.`;
}
