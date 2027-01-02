import type { ResourceOperationContext } from "@notation/resource";
import { finishCreate } from "./finish-create";

/** How often the calls are tried, in about 20 minutes. */
const ATTEMPTS = 24;

/**
 * `finishCreate` for a resource that AWS can take many minutes to make ready.
 * The calls throw a pending error while the resource isn't ready.
 */
export async function finishLongCreate(
  type: string,
  key: string,
  context: ResourceOperationContext | undefined,
  calls: (context: ResourceOperationContext) => Promise<unknown>,
): Promise<void> {
  const tries = Number(context?.tries ?? 0) + 1;
  // `finishCreate` gives up after a few waits, so this counts them itself.
  const waits = tries > ATTEMPTS ? Infinity : Math.min(tries - 1, 5);
  await finishCreate(type, key, { ...context, tries, waits }, calls);
}
