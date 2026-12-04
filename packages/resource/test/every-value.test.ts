import { describe, expect, it } from "vitest";
import { everyValue } from "src";

type Size = "small" | "large";

describe("everyValue", () => {
  it("returns the list", () => {
    expect(everyValue<Size>()(["small", "large"])).toEqual(["small", "large"]);
    expect(everyValue<1 | 2>()([1, 2])).toEqual([1, 2]);
  });

  it("doesn't compile when the list leaves out a value or has another value", () => {
    // @ts-expect-error "large" is left out
    everyValue<Size>()(["small"]);
    // @ts-expect-error "medium" isn't a Size
    everyValue<Size>()(["small", "large", "medium"]);
  });
});
