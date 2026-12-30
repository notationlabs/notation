import { describe, expect, test } from "vitest";
import {
  UNKNOWN_AFTER_APPLY,
  changedKeys,
  diffParams,
  paramChanges,
  displayParams,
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
  test("compares secrets before hiding them on either side of a change", () => {
    const fields: Schema = {
      token: {
        propertyType: "param",
        presence: "optional",
        value: string(),
        sensitive: true,
      },
      env: {
        propertyType: "param",
        presence: "optional",
        value: object(),
        sensitive: { path: ["*"] },
      },
    };
    const before = {
      token: "before",
      env: { KEPT: "same", TOKEN: "old", GONE: "removed" },
    };
    const after = {
      token: "after",
      env: { KEPT: "same", TOKEN: "new", ADD: "added" },
    };
    const hidden = { $hidden: true };
    const change = diffParams(fields, before, after, { canUpdate: true });
    expect(change.changed).toEqual(["token", "env"]);
    expect(change.patch).toEqual(after);
    expect(change.diff).toEqual({
      added: { env: { ADD: hidden } },
      deleted: { env: { GONE: null } },
      updated: { token: hidden, env: { TOKEN: hidden } },
    });
    expect(displayParams(fields, before)).toEqual({
      token: hidden,
      env: { KEPT: hidden, TOKEN: hidden, GONE: hidden },
    });
    expect(displayParams(fields, after)).toEqual({
      token: hidden,
      env: { KEPT: hidden, TOKEN: hidden, ADD: hidden },
    });
    expect(
      displayParams(fields, {
        token: null,
        env: { TOKEN: UNKNOWN_AFTER_APPLY },
      }),
    ).toEqual({
      token: null,
      env: { TOKEN: UNKNOWN_AFTER_APPLY },
    });
    expect(
      diffParams(fields, before, before, { canUpdate: true }).changed,
    ).toEqual([]);
  });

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

  test.each(["__proto__", "constructor"])(
    "shows an added key called %s as added",
    (key) => {
      for (const value of ["b", {}]) {
        const tags = Object.fromEntries([
          ["team", "a"],
          [key, value],
        ]);
        const { changed, diff } = diffParams(
          schema,
          { tags: { team: "a" } },
          { tags },
          { canUpdate: true },
        );
        expect(changed).toEqual(["tags"]);
        expect(Object.entries(diff.added.tags as object)).toEqual([
          [key, value],
        ]);
        expect(diff.updated).toEqual({});
      }
    },
  );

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

describe("a Date", () => {
  const datedSchema: Schema = {
    key: {
      propertyType: "param",
      presence: "required",
      value: string(),
      primaryKey: true,
    },
    at: {
      propertyType: "param",
      presence: "optional",
      value: object<Date>(),
      immutable: true,
    },
    doc: { propertyType: "param", presence: "optional", value: object() },
    since: {
      propertyType: "param",
      presence: "optional",
      value: object<Date>(),
      default: new Date(0),
    },
  };
  const diffDated = (
    before: Record<string, unknown>,
    after: Record<string, unknown>,
  ) =>
    diffParams(
      datedSchema,
      { key: "k", ...before },
      { key: "k", ...after },
      { canUpdate: true },
    );

  test("equal to another Date of the same instant is unchanged", () => {
    expect(diffDated({ at: new Date(5) }, { at: new Date(5) })).toEqual({
      patch: {},
      changed: [],
      replaceFields: [],
      diff: { added: {}, deleted: {}, updated: {} },
    });
    expect(changedKeys({ at: new Date(5) }, { at: new Date(5) })).toEqual([]);
  });

  test("a millisecond apart is a change, shown as ISO timestamps", () => {
    const result = diffDated({ at: new Date(5) }, { at: new Date(6) });
    expect(result.patch).toEqual({ at: new Date(6) });
    expect(result.patch.at).toBeInstanceOf(Date);
    expect(result.replaceFields).toEqual([{ name: "at", known: true }]);
    expect(result.diff).toEqual({
      added: {},
      deleted: {},
      updated: { at: "1970-01-01T00:00:00.006Z" },
    });
  });

  test("differs from an object, a string, a number and an array, both ways", () => {
    const date = new Date(0);
    for (const other of [{}, { x: 1 }, date.toISOString(), 0, [], null]) {
      expect(changedKeys({ at: date }, { at: other })).toEqual(["at"]);
      expect(changedKeys({ at: other }, { at: date })).toEqual(["at"]);
      expect(diffDated({ at: date }, { at: other }).changed).toEqual(["at"]);
      expect(diffDated({ at: other }, { at: date }).changed).toEqual(["at"]);
    }
  });

  test("shows the object that replaced it", () => {
    expect(diffDated({ at: new Date(0) }, { at: {} }).diff).toEqual({
      added: {},
      deleted: {},
      updated: { at: {} },
    });
  });

  test("is compared by instant inside arrays and records", () => {
    const doc = (ms: number) => ({ list: [{ at: new Date(ms) }], n: 1 });
    expect(diffDated({ doc: doc(1) }, { doc: doc(1) }).changed).toEqual([]);
    const result = diffDated({ doc: doc(1) }, { doc: doc(2) });
    expect(result.changed).toEqual(["doc"]);
    expect(result.patch).toEqual({ doc: doc(2) });
    expect(result.diff.updated).toEqual({
      doc: { list: { 0: { at: "1970-01-01T00:00:00.002Z" } } },
    });
    expect(
      diffDated({ doc: { at: new Date(1) } }, { doc: { at: {} } }).changed,
    ).toEqual(["doc"]);
  });

  test("added or removed is a change, and undefined counts as absent", () => {
    expect(diffDated({}, { at: new Date(0) }).changed).toEqual(["at"]);
    expect(diffDated({ at: new Date(0) }, {}).changed).toEqual(["at"]);
    expect(diffDated({}, { at: undefined }).changed).toEqual([]);
    expect(diffDated({}, { at: new Date(0) }).diff.added).toEqual({
      at: "1970-01-01T00:00:00.000Z",
    });
  });

  test("compares an unset param as its default Date", () => {
    expect(diffDated({}, { since: new Date(0) }).changed).toEqual([]);
    expect(diffDated({ since: new Date(1) }, {}).changed).toEqual(["since"]);
  });

  test("invalid on both sides is unchanged, and differs from a valid Date", () => {
    const invalid = () => new Date(Number.NaN);
    expect(diffDated({ at: invalid() }, { at: invalid() }).changed).toEqual([]);
    const result = diffDated({ at: new Date(0) }, { at: invalid() });
    expect(result.changed).toEqual(["at"]);
    expect(result.diff.updated).toEqual({ at: "Invalid Date" });
  });
});

describe("a Map, a Set and an Error", () => {
  const valueSchema: Schema = {
    key: {
      propertyType: "param",
      presence: "required",
      value: string(),
      primaryKey: true,
    },
    value: {
      propertyType: "param",
      presence: "optional",
      value: object(),
      immutable: true,
    },
  };
  const diffValue = (before: unknown, after: unknown) =>
    diffParams(
      valueSchema,
      { key: "k", value: before },
      { key: "k", value: after },
      { canUpdate: true },
    );

  test("are unchanged when copies hold the same members, in any order", () => {
    const same: [unknown, unknown][] = [
      [
        new Map<string, unknown>([
          ["a", 1],
          ["b", { at: new Date(1) }],
        ]),
        new Map<string, unknown>([
          ["b", { at: new Date(1) }],
          ["a", 1],
        ]),
      ],
      [new Map([[{ id: 1 }, "x"]]), new Map([[{ id: 1 }, "x"]])],
      [new Set([1, 2]), new Set([2, 1])],
      [
        new Set([{ id: 1 }, [new Date(2)]]),
        new Set([[new Date(2)], { id: 1 }]),
      ],
      [new Error("gone"), new Error("gone")],
      [{ list: [new Set(["x"])] }, { list: [new Set(["x"])] }],
    ];
    for (const [before, after] of same) {
      expect(diffValue(before, after).changed).toEqual([]);
      expect(changedKeys({ value: before }, { value: after })).toEqual([]);
    }
  });

  test("change when a member, a value or the message differs", () => {
    const changed: [unknown, unknown][] = [
      [new Map([["a", 1]]), new Map([["a", 2]])],
      [new Map([["a", 1]]), new Map([["b", 1]])],
      [
        new Map([["a", 1]]),
        new Map([
          ["a", 1],
          ["b", 2],
        ]),
      ],
      [new Map([["a", new Date(1)]]), new Map([["a", new Date(2)]])],
      [new Set([1, 1 + 1]), new Set([1, 3])],
      [new Set([{ id: 1 }, { id: 1 }]), new Set([{ id: 1 }, { id: 2 }])],
      [new Error("gone"), new Error("lost")],
      [new Error("gone"), new TypeError("gone")],
      [{ list: [new Set(["x"])] }, { list: [new Set(["y"])] }],
    ];
    for (const [before, after] of changed) {
      expect(diffValue(before, after)).toMatchObject({
        changed: ["value"],
        replaceFields: [{ name: "value", known: true }],
      });
      expect(changedKeys({ value: before }, { value: after })).toEqual([
        "value",
      ]);
    }
  });

  test("differ from other kinds, both ways", () => {
    const values = [new Map(), new Set(), new Error("e"), {}, [], new Date(0)];
    for (const a of values) {
      for (const b of values) {
        if (a === b) continue;
        expect(changedKeys({ value: a }, { value: b })).toEqual(["value"]);
      }
    }
  });

  test("show their members in the display diff, and keep their kind in the patch", () => {
    const after = new Map([["a", new Date(2)]]);
    const result = diffValue(new Map([["a", new Date(1)]]), after);
    expect(result.patch.value).toBe(after);
    expect(result.diff.updated).toEqual({
      value: [["a", "1970-01-01T00:00:00.002Z"]],
    });
    expect(diffValue(new Set([1]), new Set([2])).diff.updated).toEqual({
      value: [2],
    });
    expect(
      diffValue(new Error("gone"), new Error("lost")).diff.updated,
    ).toEqual({ value: "Error: lost" });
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

test("lists just the changed leaves in schema order and preserves unset, null and unknown", () => {
  const before = {
    tags: { same: "ok", removed: null, counts: [1, 2] },
    description: "known",
  };
  const after = {
    tags: { same: "ok", added: null, counts: [1, 3] },
    description: UNKNOWN_AFTER_APPLY,
  };
  const { changed } = diffParams(schema, before, after, { canUpdate: true });
  expect(paramChanges(schema, before, after, changed, "state")).toStrictEqual([
    {
      field: "description",
      before: "known",
      after: UNKNOWN_AFTER_APPLY,
      beforeFrom: "state",
    },
    { field: "tags.removed", before: null, beforeFrom: "state" },
    { field: "tags.counts.1", before: 2, after: 3, beforeFrom: "state" },
    { field: "tags.added", after: null, beforeFrom: "state" },
  ]);
});
