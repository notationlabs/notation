import * as v from "valibot";
import { expect, it } from "vitest";
import {
  readSettings,
  unmanagedSettings,
  withUnmanaged,
} from "src/resources/utils/settings";

const schema = v.strictObject({
  block: v.exactOptional(v.boolean()),
  page: v.exactOptional(
    v.strictObject({ uri: v.string(), context: v.exactOptional(v.boolean()) }),
  ),
  hosts: v.exactOptional(
    v.array(
      v.strictObject({
        name: v.string(),
        tls: v.exactOptional(v.boolean()),
      }),
    ),
  ),
});

it("leaves out members that config can't have or doesn't set", () => {
  const live = {
    block: false,
    page: { uri: "https://a", context: false, id: "1" },
    hosts: [{ name: "a", tls: false }],
    headers: { Token: ["s3cret"] },
  };
  expect(readSettings(schema, live)).toEqual({
    page: { uri: "https://a" },
    hosts: [{ name: "a" }],
  });
  const desired = {
    block: false,
    page: { uri: "https://a", context: false },
    hosts: [{ name: "a", tls: false }],
  };
  expect(readSettings(schema, live, desired)).toEqual(desired);
});

it.each([undefined, null, {}, { block: false, page: null, hosts: [] }])(
  "reads %j as unset",
  (live) => expect(readSettings(schema, live)).toBeUndefined(),
);

it("shows a setting that someone removed", () => {
  expect(readSettings(schema, { block: false }, { block: true })).toBe(
    undefined,
  );
  expect(
    readSettings(schema, { page: { uri: "b" } }, { page: { uri: "a" } }),
  ).toEqual({ page: { uri: "b" } });
});

it("adds the unmanaged members to config, and no managed ones", () => {
  const rest = unmanagedSettings(schema, {
    block: true,
    page: { uri: "https://a", id: "1" },
    headers: { Token: ["s3cret"] },
    empty: null,
  });
  expect(rest).toEqual({ page: { id: "1" }, headers: { Token: ["s3cret"] } });
  expect(withUnmanaged(schema, { page: { uri: "https://b" } }, rest)).toEqual({
    page: { uri: "https://b", id: "1" },
    headers: { Token: ["s3cret"] },
  });
  expect(withUnmanaged(schema, undefined, rest)).toEqual({
    headers: { Token: ["s3cret"] },
  });
});
