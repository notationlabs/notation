// A provider can load its own copy of @notation/resource without loading
// the reconciler that installed the check.
const key = Symbol.for("@notation/resource/before-change");
type Guard = {
  check: () => Promise<void>;
  signal?: () => AbortSignal | undefined;
};
const shared = globalThis as { [key]?: Guard };

/** Sets what {@link beforeChange} waits for. For the engine that runs the operations. */
export function setBeforeChange(
  next: () => Promise<void>,
  signal?: () => AbortSignal | undefined,
): void {
  shared[key] = { check: next, signal };
}

/**
 * Waits until the deploy has confirmed that it still has the lock of the
 * deployment. Call it in an operation of a resource before each request that
 * changes the provider. It throws when another deploy has taken the lock.
 *
 * A request through the global `fetch` doesn't need it. The engine calls it
 * before each of those, other than a GET or a HEAD.
 */
export function beforeChange(): Promise<void> {
  return shared[key]?.check() ?? Promise.resolve();
}

/**
 * Returns a signal for a client that can retry a request internally.
 * Read it after beforeChange. It aborts if the deployment loses its lock
 * or the confirmation goes stale. Outside a deployment there is no signal.
 */
export function changeSignal(): AbortSignal | undefined {
  return shared[key]?.signal?.();
}
