import { describe, expect, test } from "vitest";
import {
  UNKNOWN_AFTER_APPLY,
  changedKeys,
  diffParams,
  withDefaults,
  type Schema,
} from "src";
import { number, object, string } from "./validators";

const schema: Schema = {
  name: {
    propertyType: "param",
    presence: "required",
    value: string(),
    primaryKey: true,
  },
  region: {
    propertyType: "param",
    presence: "required",
    value: string(),
    secondaryKey: true,
  },
  path: {
    propertyType: "param",
    presence: "optional",
    value: string(),
    immutable: true,
  },
  description: { propertyType: "param", presence: "optional", value: string() },
  tags: {
    propertyType: "param",
    presence: "optional",
    value: object<Record<string, string>>(),
    immutable: true,
  },
  token: {
    propertyType: "param",
    presence: "optional",
    value: string(),
    volatile: true,
  },
  secret: {
    propertyType: "param",
    presence: "optional",
    value: string(),
    hidden: true,
  },
  arn: { propertyType: "computed", presence: "required", value: string() },
};

const previous = {
  name: "role",
  region: "eu-west-2",
  path: "/",
  description: "before",
  tags: { team: "a", env: "dev" },
  token: "t1",
  secret: "s1",
  arn: "arn:1",
};

describe("diffParams", () => {
  test("reports no change for equal params", () => {
    expect(diffParams(schema, previous, previous, { canUpdate: true })).toEqual(
      {
        patch: {},
        changed: [],
        replaceFields: [],
        diff: { added: {}, deleted: {}, updated: {} },
      },
    );
  });

  // State written by an earlier version can hold a param that the schema has
  // since dropped.
  test("ignores a stored param that is not in the schema", () => {
    expect(
      diffParams(schema, { ...previous, removed: 1 }, previous, {
        canUpdate: true,
      }),
    ).toMatchObject({ patch: {}, changed: [], replaceFields: [] });
  });

  test("updates a mutable param in place", () => {
    const result = diffParams(
      schema,
      previous,
      { ...previous, description: "after" },
      { canUpdate: true },
    );
    expect(result).toMatchObject({
      patch: { description: "after" },
      changed: ["description"],
      replaceFields: [],
      diff: { updated: { description: "after" } },
    });
  });

  test("replaces on a change to an immutable param", () => {
    const result = diffParams(
      schema,
      previous,
      { ...previous, path: "/service/", description: "after" },
      { canUpdate: true },
    );
    expect(result.changed).toEqual(["path", "description"]);
    expect(result.replaceFields).toEqual([{ name: "path", known: true }]);
  });

  test("replaces on a change to a primary or secondary key", () => {
    expect(
      diffParams(
        schema,
        previous,
        { ...previous, name: "role-2", region: "us-east-1" },
        { canUpdate: true },
      ).replaceFields,
    ).toEqual([
      { name: "name", known: true },
      { name: "region", known: true },
    ]);
  });

  test("replaces on a change anywhere inside an immutable param", () => {
    const result = diffParams(
      schema,
      previous,
      { ...previous, tags: { team: "a", env: "prod" } },
      { canUpdate: true },
    );
    expect(result.patch).toEqual({ tags: { team: "a", env: "prod" } });
    expect(result.replaceFields).toEqual([{ name: "tags", known: true }]);
  });

  test("replaces on any change when the resource cannot update", () => {
    expect(
      diffParams(
        schema,
        previous,
        { ...previous, description: "after" },
        { canUpdate: false },
      ).replaceFields,
    ).toEqual([{ name: "description", known: true }]);
  });

  test("ignores volatile, hidden and computed fields", () => {
    expect(
      diffParams(
        schema,
        previous,
        { ...previous, token: "t2", secret: "s2", arn: "arn:2" },
        { canUpdate: false },
      ).changed,
    ).toEqual([]);
  });

  test("reports a removed param as changed", () => {
    const { path: _, ...desired } = previous;
    expect(
      diffParams(schema, previous, desired, { canUpdate: true }),
    ).toMatchObject({
      changed: ["path"],
      replaceFields: [{ name: "path", known: true }],
      diff: { deleted: { path: null } },
    });
  });

  test("treats an undefined param as absent", () => {
    const { path: _, ...stored } = previous;
    expect(
      diffParams(
        schema,
        JSON.parse(JSON.stringify(stored)),
        { ...stored, path: undefined },
        { canUpdate: true },
      ).changed,
    ).toEqual([]);
  });

  test("marks an unknown immutable or key param as possibly forcing replacement", () => {
    const result = diffParams(
      schema,
      previous,
      {
        ...previous,
        name: UNKNOWN_AFTER_APPLY,
        description: UNKNOWN_AFTER_APPLY,
      },
      { canUpdate: true },
    );
    expect(result.changed).toEqual(["name", "description"]);
    expect(result.replaceFields).toEqual([{ name: "name", known: false }]);
  });

  test("recognises an unknown value after a JSON round trip", () => {
    const desired = JSON.parse(
      JSON.stringify({ ...previous, path: UNKNOWN_AFTER_APPLY }),
    );
    expect(
      diffParams(schema, previous, desired, { canUpdate: true }).replaceFields,
    ).toEqual([{ name: "path", known: false }]);
  });

  describe("a change between an array and an object", () => {
    const documentSchema: Schema = {
      key: {
        propertyType: "param",
        presence: "required",
        value: string(),
        primaryKey: true,
      },
      value: { propertyType: "param", presence: "required", value: object() },
    };
    const diffValue = (before: unknown, after: unknown) =>
      diffParams(
        documentSchema,
        { key: "k", value: before },
        { key: "k", value: after },
        { canUpdate: true },
      );

    test("is a change at the top level of a param", () => {
      expect(diffValue({}, [])).toEqual({
        patch: { value: [] },
        changed: ["value"],
        replaceFields: [],
        diff: { added: {}, deleted: {}, updated: { value: [] } },
      });
      expect(diffValue({ 0: "x" }, ["x"]).changed).toEqual(["value"]);
    });

    test("is a change at a nested path, and shows at that path", () => {
      const result = diffValue(
        { routes: { a: { 0: "x" } }, other: 1 },
        { routes: { a: ["x"] }, other: 1 },
      );
      expect(result.patch).toEqual({
        value: { routes: { a: ["x"] }, other: 1 },
      });
      expect(result.diff).toEqual({
        added: {},
        deleted: {},
        updated: { value: { routes: { a: ["x"] } } },
      });
    });

    test("shows the new value in place of the keys added under it", () => {
      expect(diffValue({ list: [] }, { list: { x: 1 } }).diff).toEqual({
        added: {},
        deleted: {},
        updated: { value: { list: { x: 1 } } },
      });
    });

    test("is a changed key in changedKeys", () => {
      expect(changedKeys({ a: [], b: 1 }, { a: {}, b: 1 })).toEqual(["a"]);
    });
  });
});

describe("withDefaults", () => {
  const withDefault: Schema = {
    retention: {
      propertyType: "param",
      presence: "optional",
      value: number(),
      default: null,
    },
    size: {
      propertyType: "param",
      presence: "optional",
      value: number(),
      default: 10,
    },
    label: { propertyType: "param", presence: "optional", value: string() },
  };

  test("fills a param that is missing or undefined", () => {
    expect(withDefaults(withDefault, { size: undefined })).toEqual({
      retention: null,
      size: 10,
    });
  });

  test("keeps a value and a null that the params hold", () => {
    expect(withDefaults(withDefault, { retention: 30, size: null })).toEqual({
      retention: 30,
      size: null,
    });
  });

  test("leaves a param without a default unset", () => {
    expect(withDefaults(withDefault, {})).not.toHaveProperty("label");
  });

  test("makes diffParams compare an unset param as its default", () => {
    expect(
      diffParams(withDefault, { retention: 30 }, {}, { canUpdate: true }),
    ).toMatchObject({ patch: { retention: null }, changed: ["retention"] });
    expect(
      diffParams(
        withDefault,
        {},
        { retention: null, size: 10 },
        {
          canUpdate: true,
        },
      ).changed,
    ).toEqual([]);
  });
});
