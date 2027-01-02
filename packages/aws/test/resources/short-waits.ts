import { ResourceOperationPendingError } from "@notation/resource";

/**
 * Makes each wait of `src/resources/utils/wait` a short one. Pass it to
 * `vi.mock`, because the database engine of a deploy works through every
 * second of a long wait, also with fake timers.
 */
export async function shortWaits(original: () => Promise<unknown>) {
  const wait = (await original()) as typeof import("src/resources/utils/wait");
  const short = (error: unknown) =>
    ResourceOperationPendingError.is(error)
      ? new ResourceOperationPendingError(error.message, {
          retryAfterMs: 1,
          callbackContext: error.callbackContext,
        })
      : error;
  return {
    ...wait,
    waiting: (...args: Parameters<typeof wait.waiting>) =>
      short(wait.waiting(...args)),
    waitingLong: (...args: Parameters<typeof wait.waitingLong>) =>
      short(wait.waitingLong(...args)),
    checkState: (...args: Parameters<typeof wait.checkState>) => {
      try {
        wait.checkState(...args);
      } catch (error) {
        throw short(error);
      }
    },
  };
}
