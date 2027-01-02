import { setTimeout as sleep } from "node:timers/promises";
import {
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { mapToStandardError } from "src/resources/utils/errors";

/** Runs an operation as deploy does, until it ends. The waits take no time. */
export async function settle<T>(
  run: (context?: ResourceOperationContext) => Promise<T>,
): Promise<T> {
  let context: ResourceOperationContext | undefined;
  for (let i = 0; i < 30; i++) {
    try {
      return await run(context);
    } catch (error) {
      if (!ResourceOperationPendingError.is(error)) throw error;
      context = error.callbackContext;
    }
  }
  throw new Error("still pending");
}

/**
 * Makes a call again while AWS refuses it for too many requests. Live tests
 * share the limits of the account, such as five requests a second for Route 53.
 */
export async function patiently<T>(call: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const pending = mapToStandardError(error);
      if (!ResourceOperationPendingError.is(pending) || attempt === 12) {
        throw error;
      }
      await sleep(5_000);
    }
  }
}

/** An error without an answer, as the SDK throws it for a broken connection. */
export const lostReply = () =>
  Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
