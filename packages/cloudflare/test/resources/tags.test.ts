import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { tagsSchema } from "src/resources/tags";

describe("tagsSchema", () => {
  const isValid = (tags: unknown) => {
    return v.is(tagsSchema("A queue", "QueueTags"), tags);
  };
  const count = (n: number) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, "v"]));

  // Cloudflare accepts each of these and returns it unchanged.
  it.each([
    ["25 tags", count(25)],
    ["keys that differ in case", { K: "1", k: "2" }],
    ["a key that starts with a hyphen", { "-a": "1" }],
    ["letters and digits of other scripts", { 中文: "1", "٣": "2", ª: "3" }],
    ["the key constructor", { constructor: "1" }],
    ["the key prototype", { prototype: "1" }],
    ["a key of 256 letters outside the BMP", { ["𝒜".repeat(256)]: "1" }],
    ["an empty value", { k: "" }],
    ["a value with spaces and line breaks", { k: " a\r\n\tb " }],
    ["a value of 1024 emoji", { k: "😀".repeat(1024) }],
  ])("accepts %s", (_, tags) => {
    expect(isValid(tags)).toBe(true);
  });

  it.each([
    ["no tags", {}],
    ["null", null],
    ["26 tags", count(26)],
    ["an empty key", { "": "1" }],
    ["a key with a space", { "a b": "1" }],
    ["a key with a colon", { "cf:x": "1" }],
    ["a key with a slash", { "a/b": "1" }],
    ["a key that ends with a line break", { "a\n": "1" }],
    ["a key with a combining mark", { "e\u0301": "1" }],
    ["a key with an emoji", { "😀": "1" }],
    ["a key with a superscript digit", { "a²": "1" }],
    ["a key with a Roman numeral", { Ⅳ: "1" }],
    ["a key of 257 characters", { ["k".repeat(257)]: "1" }],
    ["a value of 1025 characters", { k: "v".repeat(1025) }],
    ["a value with a null character", { k: "a\0" }],
    ["a value with an unpaired surrogate", { k: "\ud800" }],
    ["a value that is a number", { k: 1 }],
    ["a value that is undefined", { k: undefined }],
  ])("refuses %s", (_, tags) => {
    expect(isValid(tags)).toBe(false);
  });

  it("names the resource and its class in the errors", () => {
    const errorOf = (tags: unknown) =>
      v.safeParse(tagsSchema("A queue", "QueueTags"), tags).issues?.[0].message;

    expect(errorOf(count(26))).toBe("A queue can have at most 25 tags.");
    expect(errorOf({})).toContain("remove the QueueTags resource");
  });
});
