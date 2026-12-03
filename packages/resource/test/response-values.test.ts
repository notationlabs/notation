import { describe, expect, it } from "vitest";
import { definedStrings, query, withoutNulls } from "src";

describe("withoutNulls", () => {
  it("leaves out null members, inside objects and lists", () => {
    expect(
      withoutNulls({ a: null, b: { c: null, d: 1 }, e: [{ f: null }] }),
    ).toEqual({ b: { d: 1 }, e: [{}] });
  });
});

describe("query", () => {
  it("returns the values that are set, as a query string", () => {
    expect(query({ a: 1, b: undefined, c: null, d: "x y" })).toBe(
      "?a=1&d=x%20y",
    );
  });

  it("returns an empty string when no value is set", () => {
    expect(query({ a: undefined })).toBe("");
  });
});

describe("definedStrings", () => {
  it("leaves out undefined and null, and turns the rest into strings", () => {
    expect(definedStrings({ a: 1, b: undefined, c: null, d: true })).toEqual({
      a: "1",
      d: "true",
    });
  });
});
