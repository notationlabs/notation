import { setBeforeChange } from "@notation/resource";
import { afterEach, expect, it, vi } from "vitest";
import { lambdaClient } from "src/resources/utils/aws-clients";

afterEach(() => {
  setBeforeChange(async () => {});
});

it("confirms the lock before a call that changes something", async () => {
  const lost = new Error("lost");
  const check = vi.fn(async () => {
    throw lost;
  });
  setBeforeChange(check);

  await expect(
    lambdaClient().deleteFunction({ FunctionName: "checkout" }),
  ).rejects.toBe(lost);
  expect(check).toHaveBeenCalledOnce();
});
