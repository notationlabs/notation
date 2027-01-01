import { expect, it } from "vitest";
import { checkState, waiting } from "src/resources/utils/wait";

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
