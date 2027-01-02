import { expect, it } from "vitest";
import { withDecodedJson } from "src/resources/utils/decoded-json";

const config = { Policy: '{\n  "Sid": "a b",\n  "Path": "/x%2Fy"\n}' };
const read = (Policy?: string, wanted: object | undefined = config) =>
  withDecodedJson({ Policy, Name: "%41" }, wanted, ["Policy"]);

it("returns the text of the config if only white space differs", () => {
  const compact = '{"Sid":"a b","Path":"/x%2Fy"}';
  expect(read(encodeURIComponent(compact))).toEqual({ ...config, Name: "%41" });
  expect(read(encodeURIComponent(config.Policy)).Policy).toBe(config.Policy);
  expect(read(compact).Policy).toBe(config.Policy);
});

it.each([
  ["white space in a string", '{"Sid":"ab","Path":"/x%2Fy"}'],
  ["an encoded character in a string", '{"Sid":"a b","Path":"/x/y"}'],
  ["the order of the members", '{"Path":"/x%2Fy","Sid":"a b"}'],
  ["a repeated member", '{"Sid":"c","Sid":"a b","Path":"/x%2Fy"}'],
])("shows a difference in %s", (_, document) => {
  expect(read(encodeURIComponent(document)).Policy).toBe(document);
  expect(read(document).Policy).toBe(document);
});

it("tells numbers apart that JavaScript reads as the same", () => {
  const live = '{"a":12345678901234567891}';
  const wanted = { Policy: '{"a": 12345678901234567892}' };
  expect(read(encodeURIComponent(live), wanted).Policy).toBe(live);
});

it("returns the decoded text without a text in the config", () => {
  const unknown = { Policy: { $unknown: "after-apply" } };
  for (const wanted of [{}, unknown]) {
    expect(read("%7B%22a%22%3A1%7D", wanted).Policy).toBe('{"a":1}');
  }
  expect(withDecodedJson({ Policy: "%7B%7D" }, undefined, ["Policy"])).toEqual({
    Policy: "{}",
  });
  expect(read(undefined).Policy).toBeUndefined();
});
