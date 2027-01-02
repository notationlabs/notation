import {
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";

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

/** An error without an answer, as the SDK throws it for a broken connection. */
export const lostReply = () =>
  Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
