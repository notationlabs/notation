import { isUnknownAfterApply } from "@notation/resource";

/**
 * Returns a message for a `rejectChange` when code no longer sets one of the
 * params `names` that an earlier deploy set. Use it for optional params of
 * which the blueprint doesn't say how to clear them: an update without the
 * param could keep the old value while the deploy succeeds.
 */
export function refuseUnset<Params extends object>(
  previous: Partial<Params>,
  desired: Params | undefined,
  names: readonly (keyof Params & string)[],
): string | undefined {
  if (!desired || isUnknownAfterApply(desired)) return undefined;
  const unset = names.find(
    (name) => previous[name] !== undefined && desired[name] === undefined,
  );
  return unset === undefined
    ? undefined
    : `${unset} can't be removed, because it isn't known how Cloudflare clears it. Set it to another value instead.`;
}
