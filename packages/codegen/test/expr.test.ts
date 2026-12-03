import { describe, expect, it } from "vitest";
import {
  importLines,
  importsOf,
  paramsOf,
  literal,
  writeExpression,
  type Expression,
} from "../src/expr.ts";

const write = (value: Expression) => writeExpression(value, "GET /x");

describe("writeExpression", () => {
  it("writes a field of the input with its flat name", () => {
    expect(write({ input: "status.ssl" })).toBe("input.status_ssl");
  });

  it("writes a literal part of a template as escaped text", () => {
    expect(write({ template: [{ literal: "/a`${b}" }, { param: "c" }] })).toBe(
      "`/a\\`\\${b}${c}`",
    );
  });

  it("writes a name imported as a namespace member", () => {
    expect(
      write({ imported: "GetThingCommand", from: "sdk-pkg", namespace: "sdk" }),
    ).toBe("sdk.GetThingCommand");
  });

  it("writes a call of an imported function", () => {
    expect(
      write({
        call: { imported: "query", from: "@notation/resource" },
        args: [{ literal: 1 }],
      }),
    ).toBe("query(1)");
  });
});

describe("paramsOf", () => {
  it("finds the parameters that the expression uses, at any depth", () => {
    expect(
      paramsOf({
        template: [
          { literal: "/things/" },
          { call: { global: "encodeURIComponent" }, args: [{ param: "id" }] },
        ],
      }),
    ).toEqual(["id"]);
  });
});

describe("importsOf", () => {
  it("imports each imported name that the expression uses, at any depth", () => {
    expect(
      importsOf({
        object: [
          ["a", { imported: "A", from: "a-pkg" }],
          [
            "b",
            {
              call: { global: "encodeURIComponent" },
              args: [{ imported: "B", from: "b-pkg", namespace: "b" }],
            },
          ],
        ],
      }),
    ).toEqual([
      { from: "a-pkg", names: ["A"] },
      { from: "b-pkg", namespace: "b" },
    ]);
  });
});

describe("literal", () => {
  it("builds objects from dotted paths", () => {
    expect(
      literal([
        ["input.a", "a"],
        ["input.b", "x.b"],
        ["input.c", "x.c"],
      ]),
    ).toBe("{ a: input.a, x: { b: input.b, c: input.c, }, }");
  });

  it("builds a list from the positions of its entries", () => {
    expect(
      literal([
        ["input.b", "names[1]"],
        ["input.a", "names[0]"],
      ]),
    ).toBe("{ names: [input.a, input.b], }");
  });

  it("builds a list of objects, and lists inside them", () => {
    expect(
      literal([
        ["input.name", "Filters[0].Values[0]"],
        ["input.kind", "Filters[0].Kind"],
      ]),
    ).toBe("{ Filters: [{ Values: [input.name], Kind: input.kind, }], }");
  });

  it("accepts the same value sent twice to a path", () => {
    expect(
      literal([
        ["input.a", "a"],
        ["input.a", "a"],
      ]),
    ).toBe("{ a: input.a, }");
  });

  it("refuses [], which means every entry of a list", () => {
    expect(() => literal([["input.a", "names[]"]], "Describe")).toThrow(
      "Describe sends names[], but [] means every entry of a list",
    );
  });

  it("refuses a list with a gap in its positions", () => {
    expect(() => literal([["input.a", "names[1]"]], "Describe")).toThrow(
      "Describe sends entry 1 of names, but not entry 0",
    );
  });

  it("refuses a path that is used as an object and as a list", () => {
    expect(() =>
      literal(
        [
          ["input.a", "x.b"],
          ["input.c", "x[0]"],
        ],
        "Describe",
      ),
    ).toThrow(
      "Describe sends x[0], which uses x as a list, but another path uses it as an object",
    );
  });

  it("refuses a path inside a value that another path sends", () => {
    expect(() =>
      literal(
        [
          ["input.a", "x"],
          ["input.b", "x.b"],
        ],
        "Describe",
      ),
    ).toThrow(
      "Describe sends x.b, which uses x as an object, but another path uses it as a value",
    );
  });

  it("refuses a value sent to a path that another path uses as an object", () => {
    expect(() =>
      literal(
        [
          ["input.b", "x.b"],
          ["input.a", "x"],
        ],
        "Describe",
      ),
    ).toThrow(
      "Describe sends a value to x, but another path uses it as an object",
    );
  });

  it("refuses two values sent to a path", () => {
    expect(() =>
      literal(
        [
          ["input.a", "names[0]"],
          ["input.b", "names[0]"],
        ],
        "Describe",
      ),
    ).toThrow("Describe sends two values to names[0]");
  });

  it("refuses a path that isn't members and positions", () => {
    expect(() => literal([["input.a", "a..b"]], "Describe")).toThrow(
      "Describe sends a..b, which is not a path",
    );
    expect(() => literal([["input.a", "a[01]"]], "Describe")).toThrow(
      "Describe sends a[01], which is not a path",
    );
  });
});

describe("importLines", () => {
  it("merges the names imported from one module, in the order they come", () => {
    expect(
      importLines([
        { from: "a", names: ["x"] },
        { from: "b", namespace: "b" },
        { from: "a", names: ["y", "x"] },
      ]),
    ).toEqual(['import { x, y } from "a";', 'import * as b from "b";']);
  });

  it("marks type names, and imports a module of types only with import type", () => {
    expect(
      importLines([
        { from: "a", names: ["X"], types: ["XInstance"] },
        { from: "b", types: ["Operation"] },
        { from: "b", types: ["Operation"] },
      ]),
    ).toEqual([
      'import { X, type XInstance } from "a";',
      'import type { Operation } from "b";',
    ]);
  });

  it("imports a name as a value when one import has it as a value and another as a type", () => {
    expect(
      importLines([
        { from: "a", types: ["X"] },
        { from: "a", names: ["X"] },
      ]),
    ).toEqual(['import { X } from "a";']);
  });

  it("puts packages first, then modules of src/, then relative modules", () => {
    expect(
      importLines([
        { from: "./shared", namespace: "shared" },
        { from: "src/a", names: ["a"] },
        { from: "b", names: ["b"] },
        { from: "src/c", names: ["c"] },
      ]),
    ).toEqual([
      'import { b } from "b";',
      'import { a } from "src/a";',
      'import { c } from "src/c";',
      'import * as shared from "./shared";',
    ]);
  });

  it("refuses an import without names or a namespace", () => {
    expect(() => importLines([{ from: "a" }])).toThrow(
      "An import from a has no names",
    );
  });
});
