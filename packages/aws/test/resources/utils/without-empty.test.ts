import { expect, it } from "vitest";
import { withoutEmpty } from "src/resources/utils/without-empty";

it("leaves out the members that are not set", () => {
  const read = { a: {}, b: { c: {} }, d: [], e: false, f: null };
  expect(withoutEmpty(read)).toEqual({
    b: { c: {} },
    d: [],
    e: false,
    f: null,
  });
  expect(withoutEmpty(undefined)).toBeUndefined();
});
