import { DEFAULT_MAX_OPERATION_ATTEMPTS } from "@notation/reconciler";
import type { ResourceOperationContext } from "@notation/resource";
import { expect, it } from "vitest";
import { waitingLong } from "src/resources/utils/wait-long";

it("waits more than an hour before deploy gives up", () => {
  let context: ResourceOperationContext | undefined;
  let waited = 0;
  // Deploy doesn't wait after the last attempt.
  for (let n = 1; n < DEFAULT_MAX_OPERATION_ATTEMPTS; n += 1) {
    const error = waitingLong("the cluster", context);
    waited += error.retryAfterMs!;
    context = error.callbackContext;
  }
  // A new MSK cluster took more than 32 minutes.
  expect(waited).toBeGreaterThan(60 * 60_000);
});
