let check: () => Promise<void> = async () => {};

/** Sets what {@link beforeChange} waits for. For the engine that runs the operations. */
export function setBeforeChange(next: () => Promise<void>): void {
  check = next;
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
  return check();
}
