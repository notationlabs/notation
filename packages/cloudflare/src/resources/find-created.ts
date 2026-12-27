const LOOKUP_ATTEMPTS = 5;
const LOOKUP_INTERVAL_MS = 1_000;

/**
 * Looks for the resource that a create with an unknown outcome may have made.
 * It calls `find` several times, because Cloudflare's list may not have a new
 * resource yet, and the network failure that lost the create's response can
 * also fail the list call. Returns `undefined` if no call finds the resource.
 */
export async function findCreated<T>(
  find: () => Promise<T | undefined>,
): Promise<T | undefined> {
  for (let attempt = 1; ; attempt++) {
    const found = await find().catch(() => undefined);
    if (found || attempt === LOOKUP_ATTEMPTS) return found;
    await new Promise((resolve) => setTimeout(resolve, LOOKUP_INTERVAL_MS));
  }
}
