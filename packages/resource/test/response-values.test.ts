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
  it("leaves out undefined and null, and keeps the order of the members", () => {
    expect(query({ b: 1, a: null, c: undefined, d: true })).toBe("?b=1&d=true");
    expect(query({ z: 1, "2": 2, a: 3 })).toBe("?2=2&z=1&a=3");
  });

  it("returns an empty string when no value is set", () => {
    expect(query({ a: undefined })).toBe("");
  });

  it("encodes a value as a form does", () => {
    expect(query({ a: "x y" })).toBe("?a=x+y");
    expect(query({ a: "!~'()*-._" })).toBe("?a=%21%7E%27%28%29*-._");
    expect(query({ a: "é/?#" })).toBe("?a=%C3%A9%2F%3F%23");
  });

  it("encodes a name as a form does", () => {
    expect(query({ "a b&c=": 1 })).toBe("?a+b%26c%3D=1");
  });

  it("sends a lone surrogate as U+FFFD, instead of throwing", () => {
    expect(query({ a: "\uD800b" })).toBe("?a=%EF%BF%BDb");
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
