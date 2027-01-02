import { expect, it } from "vitest";
import { checkFailures } from "src/resources/utils/failures";

it("throws only if the answer lists a failure", () => {
  for (const none of [undefined, null, [], {}, 0, true]) {
    expect(() => checkFailures("DeleteThings", none)).not.toThrow();
  }
  expect(() => checkFailures("DeleteThings", [{ reason: "IN_USE" }])).toThrow(
    'DeleteThings failed: [{"reason":"IN_USE"}]',
  );
  expect(() => checkFailures("DeleteThings", 1)).toThrow();
  expect(() => checkFailures("DeleteThings", false)).toThrow();
});
