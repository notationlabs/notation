import { expect, it } from "vitest";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";

type Params = { a?: string; b?: number; c?: string[]; d?: boolean };
const names = ["a", "b", "c", "d"] as const;
const unset = (
  patch: Params,
  params: Params,
  current: object,
  exclusive?: ["a", "b"][],
) => unsetSettings<Params>(patch, params, current, [...names], exclusive);

it("returns what the config leaves out", () => {
  const current = { a: "theirs", b: 0, c: ["x"], d: false };
  expect(unset({ a: "ours" }, { a: "ours" }, current)).toEqual({
    b: 0,
    c: ["x"],
    d: false,
  });
});

it("leaves out what the last deploy had", () => {
  const current = { a: "old", b: 1 };
  expect(unset({ a: undefined }, {}, current)).toEqual({ b: 1 });
});

it("leaves out empty values", () => {
  const current = { a: "", b: null, c: [], d: undefined };
  expect(unset({}, {}, current)).toEqual({});
});

it("keeps an empty member, which can have a meaning", () => {
  const action = { action: { allow: {} } };
  const settings = unsetSettings<{ rule?: object }>({}, {}, { rule: action }, [
    "rule",
  ]);
  expect(settings).toEqual({ rule: action });
});

it("leaves out what AWS refuses together with the config", () => {
  const current = { a: "theirs", b: 1 };
  expect(unset({}, { b: 2 }, current, [["a", "b"]])).toEqual({});
  expect(unset({}, { a: "ours" }, current, [["a", "b"]])).toEqual({});
  // AWS can report the second as a result of the first.
  expect(unset({}, {}, current, [["a", "b"]])).toEqual({ a: "theirs" });
});

it("leaves out what AWS derived from a setting that the config has removed", () => {
  const derived = { a: "derived", b: 1 };
  expect(unset({ b: undefined }, {}, derived, [["a", "b"]])).toEqual({});
  expect(unset({ a: undefined }, {}, derived, [["a", "b"]])).toEqual({});
  // Someone has replaced the removed setting with the other one.
  expect(unset({ b: undefined }, {}, { a: "theirs" }, [["a", "b"]])).toEqual({
    a: "theirs",
  });
});

it("leaves out what AWS doesn't accept with another setting", () => {
  const send = (params: Params) =>
    unsetSettings<Params>({}, params, { a: "step", b: 1 }, ["b"], [], {
      b: ["a", ["step"]],
    });
  expect(send({ a: "step" })).toEqual({ b: 1 });
  expect(send({ a: "target" })).toEqual({});
  expect(send({})).toEqual({ b: 1 });
});

it("names the settings in an error, and hides their values", () => {
  const error = new Error("Invalid value s3cret-value");
  const { message } = explainUnsetSettings(error, { a: "s3cret-value" });
  expect(message).toContain("the current value of a, which the config leaves");
  expect(message).not.toContain("s3cret-value");
  expect(explainUnsetSettings(new Error("Refused"), {}).message).toBe(
    "Refused",
  );
});
