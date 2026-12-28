import { providerName } from "./provider";
import type { Style } from "../style";

/**
 * Says for which fields the provider still returns the value from before a
 * recent update. Without it, a user who looks in the provider's console would
 * think that Notation missed a change.
 */
export function lagLines(
  style: Style,
  resources: { id: string; ignoredDrift?: string[] }[],
): string[] {
  return resources.flatMap(({ id, ignoredDrift = [] }) =>
    ignoredDrift.length === 0
      ? []
      : [
          `${id}: ${style("dim", `${ignoredDrift.join(", ")} ${ignoredDrift.length === 1 ? "was" : "were"} updated just now, and ${providerName(id)} still returns the old value${ignoredDrift.length === 1 ? "" : "s"}`)}`,
        ],
  );
}
