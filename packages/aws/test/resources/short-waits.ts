import { ResourceOperationPendingError } from "@notation/resource";

type Wait = typeof import("src/resources/utils/wait");
type WaitLong = typeof import("src/resources/utils/wait-long");

/**
 * Makes each wait of `src/resources/utils/wait` or `wait-long` a short one.
 * Pass it to `vi.mock`, because the database engine of a deploy works through
 * every second of a long wait, also with fake timers.
 */
export async function shortWaits(original: () => Promise<unknown>) {
  const wait = (await original()) as Partial<Wait & WaitLong>;
  const short = (error: unknown) =>
    ResourceOperationPendingError.is(error)
      ? new ResourceOperationPendingError(error.message, {
          retryAfterMs: 1,
          callbackContext: error.callbackContext,
        })
      : error;
  const { waiting, waitingLong, checkState } = wait;
  return {
    ...wait,
    ...(waiting && {
      waiting: (...args: Parameters<Wait["waiting"]>) =>
        short(waiting(...args)),
    }),
    ...(waitingLong && {
      waitingLong: (...args: Parameters<WaitLong["waitingLong"]>) =>
        short(waitingLong(...args)),
    }),
    ...(checkState && {
      checkState: (...args: Parameters<Wait["checkState"]>) => {
        try {
          checkState(...args);
        } catch (error) {
          throw short(error);
        }
      },
    }),
  };
}
