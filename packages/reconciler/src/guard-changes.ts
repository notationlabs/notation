import { AsyncLocalStorage } from "node:async_hooks";
import { beforeChange, setBeforeChange } from "@notation/resource";

type Guard = {
  check: () => Promise<void>;
  signal?: () => AbortSignal;
};

// A provider and the CLI can load different copies of the reconciler.
// They must use the same check and wrap each request only once.
const key = Symbol.for("@notation/reconciler/guard-changes");
const shared = globalThis as { [key]?: AsyncLocalStorage<Guard> };
if (!shared[key]) {
  shared[key] = new AsyncLocalStorage<Guard>();
  guardFetch();
}
const checks = shared[key];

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
function guardFetch() {
  const send = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const method =
      init?.method ?? (input instanceof Request ? input.method : "");
    if (!/^(GET|HEAD)?$/i.test(method)) {
      await beforeChange();
      // A 307 or 308 can make fetch send the change again without calling
      // this wrapper. Leave explicit manual redirect handling to the caller.
      const redirect =
        init?.redirect ??
        (input instanceof Request ? input.redirect : "follow");
      if (checks.getStore() && redirect === "follow") {
        return await sendOnce(send, input, init);
      }
    }
    return send(input, init);
  };
}

/**
 * Sends a request, and fails like a lost connection when the answer is a
 * redirect. The provider may have made the change, so the outcome is unknown.
 */
async function sendOnce(
  send: typeof fetch,
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
): Promise<Response> {
  // Not `redirect: "error"`, because Cloudflare Workers refuse it.
  const response = await send(input, { ...init, redirect: "manual" });
  const redirected =
    response.type === "opaqueredirect" ||
    [301, 302, 303, 307, 308].includes(response.status);
  if (!redirected) return response;
  await response.body?.cancel();
  throw new TypeError("fetch failed", {
    cause: new Error(
      `The provider answered with a redirect (status ${response.status}), which deploy doesn't follow for a change.`,
    ),
  });
}
