import { ResourceOperationPendingError } from "@notation/resource";
import { expect, it } from "vitest";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";

const states = { changing: ["CREATING"], failed: ["FAILED"] };
const check = (state: string | undefined) => () =>
  checkState("the group", state, states, { updated: true, waits: 1 });

it("waits while a resource changes, and fails if the change failed", () => {
  expect(check("ACTIVE")).not.toThrow();
  expect(check(undefined)).not.toThrow();
  expect(check("FAILED")).toThrow("the state FAILED for the group");
  expect(check("CREATING")).toThrow(
    expect.objectContaining({
      message: "Waiting for the group, which is CREATING",
      retryAfterMs: 4_000,
      callbackContext: { updated: true, waits: 2 },
    }),
  );
});

it("waits up to a minute", () => {
  expect(waiting("it", undefined, { deleting: true })).toMatchObject({
    retryAfterMs: 2_000,
    callbackContext: { deleting: true, waits: 1 },
  });
  expect(waiting("it", { waits: 20 }).retryAfterMs).toBe(60_000);
});

it("keeps the context when a call has to be repeated", async () => {
  const limited = new ResourceOperationPendingError("Slow down", {
    retryAfterMs: 10_000,
    throttled: true,
  });
  const fail = (error: unknown) => async () => {
    throw error;
  };
  await expect(keepContext({ done: 1 }, fail(limited))).rejects.toMatchObject({
    message: "Slow down",
    retryAfterMs: 10_000,
    throttled: true,
    callbackContext: { done: 1 },
  });
  await expect(keepContext(undefined, fail(limited))).rejects.toBe(limited);
  const own = waiting("it", { done: 1 }, { done: 2 });
  await expect(keepContext({ done: 1 }, fail(own))).rejects.toBe(own);
  const refused = new Error("refused");
  await expect(keepContext({ done: 1 }, fail(refused))).rejects.toBe(refused);
});
