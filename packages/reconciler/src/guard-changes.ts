import { AsyncLocalStorage } from "node:async_hooks";
import { beforeChange, setBeforeChange } from "@notation/resource";

const checks = new AsyncLocalStorage<() => Promise<void>>();

/**
 * Runs an operation of a resource, and waits for `check` before each request
 * of the operation that changes the provider. The request isn't sent when
 * `check` throws.
 */
export function guardChanges<T>(
  check: () => Promise<void>,
  operation: () => T,
) {
  return checks.run(check, operation);
}

setBeforeChange(async () => {
  await checks.getStore()?.();
});

// The generated clients repeat a request themselves, for example after a rate
// limit, and have no option for a check. So the check is in `fetch`.
const send = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const method = init?.method ?? (input instanceof Request ? input.method : "");
  if (!/^(GET|HEAD)?$/i.test(method)) await beforeChange();
  return send(input, init);
};
