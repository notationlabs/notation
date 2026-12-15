import {
  ResourceNotFoundError,
  ResourceOperationPendingError,
  stateless,
  validateParams,
} from "@notation/resource";
import { KVValue } from "./kv-value";
import {
  keyExists,
  NamespaceNotFound,
  WRITE_CHECK_INTERVAL_MS,
} from "./kv-operations";

export const StatelessKVValue = stateless(KVValue, {
  config: ["Key", "Value"],
  async deploy(resource, context) {
    const params = await resource.getParams();
    await validateParams(resource, params, "deploy");
    const key = resource.keyOf(params);

    async function read() {
      try {
        if (!(await keyExists(key))) return undefined;

        const live = resource.toResult(await resource.read(key));

        if (typeof live.Value !== "string") throw new Error("Missing Value");

        return { ...key, Value: live.Value };
      } catch (error) {
        if (
          !(error instanceof NamespaceNotFound) &&
          !ResourceNotFoundError.is(error)
        ) {
          throw error;
        }
        throw new ResourceOperationPendingError(
          `Waiting for KV to return ${key.Key} in namespace ${key.NamespaceId}`,
          { retryAfterMs: WRITE_CHECK_INTERVAL_MS, cause: error },
        );
      }
    }

    const live = await context.until(read);

    if (live?.Value === params.Value) return params;

    if (live) {
      await context.change("update", (operation) =>
        resource.update(key, params, params, live, operation),
      );
    } else {
      await context.change("create", (operation) =>
        resource.create(params, operation),
      );
    }

    await context.until(
      read,
      (result) => result?.Value === params.Value,
      WRITE_CHECK_INTERVAL_MS,
    );
    return params;
  },
});
