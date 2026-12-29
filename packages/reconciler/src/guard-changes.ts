import { AsyncLocalStorage } from "node:async_hooks";
import { beforeChange, setBeforeChange } from "@notation/resource";

const checks = new AsyncLocalStorage<{
  check: () => Promise<void>;
  signal?: () => AbortSignal;
}>();

/**
 * Runs an operation of a resource, and waits for `check` before each request
 * of the operation that changes the provider. The request isn't sent when
 * `check` throws.
 */
export function guardChanges<T>(
  check: () => Promise<void>,
  operation: () => T,
  signal?: () => AbortSignal,
) {
  return checks.run({ check, signal }, operation);
}

setBeforeChange(
  async () => {
    await checks.getStore()?.check();
  },
  () => checks.getStore()?.signal?.(),
);

// The generated clients repeat a request themselves, for example after a rate
// limit, and have no option for a check. So the check is in `fetch`.
const send = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const method = init?.method ?? (input instanceof Request ? input.method : "");
  if (!/^(GET|HEAD)?$/i.test(method)) {
    await beforeChange();
    // A 307 or 308 can make fetch send the change again without calling
    // this wrapper. Leave explicit manual redirect handling to the caller.
    const redirect =
      init?.redirect ?? (input instanceof Request ? input.redirect : "follow");
    if (checks.getStore() && redirect === "follow") {
      return send(input, { ...init, redirect: "error" });
    }
  }
  return send(input, init);
};
