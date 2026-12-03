import { describe, expect, it } from "vitest";
import type { BlueprintError } from "../src/blueprint.ts";
import { importLines, literal, messageMatcher } from "../src/code.ts";

const error = (fields: Partial<BlueprintError>) =>
  ({ kind: "invalid input", ...fields }) as BlueprintError;

describe("messageMatcher", () => {
  it("leaves out the message of an error with a code of its own", () => {
    const own = error({ code: "A", message: "text" });

    expect(messageMatcher(own, [own, error({ code: "B" })])).toBeUndefined();
  });

  it("matches the message of an error that shares its code", () => {
    const first = error({ code: "A", message: "first" });
    const second = error({ code: "A", message: "second" });

    expect(messageMatcher(first, [first, second])).toBe("first");
  });

  it("matches a message with placeholders as a regex", () => {
    const own = error({ message: "Log group '{name}' not found." });

    expect(messageMatcher(own, [own])).toEqual({
      matches: "^Log group '.*' not found\\.$",
    });
  });

  it("leaves out the message of the only error of its code without one", () => {
    const bare = error({ code: "A" });
    const other = error({ code: "A", message: "other" });

    expect(messageMatcher(bare, [bare, other])).toBeUndefined();
  });

  it("refuses two errors of one code without a message", () => {
    const first = error({ code: "A" });
    const second = error({ code: "A", kind: "retry" });

    expect(() => messageMatcher(first, [first, second])).toThrow(
      "has neither a code of its own nor a message to match",
    );
  });

  it("matches the message of an error without a code", () => {
    const own = error({ status: 400, message: "Bad request" });

    expect(messageMatcher(own, [own])).toBe("Bad request");
  });

  it("matches an error without a code or message by a status of its own", () => {
    const own = error({ status: 429, kind: "retry" });

    expect(messageMatcher(own, [own, error({ status: 400 })])).toBeUndefined();
  });

  it("refuses an error without a code or message whose status another error has", () => {
    const first = error({ status: 400 });
    const second = error({ status: 400, kind: "refused" });

    expect(() => messageMatcher(first, [first, second])).toThrow(
      "has no code or message, and no status of its own",
    );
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

  it("refuses an import without names or a namespace", () => {
    expect(() => importLines([{ from: "a" }])).toThrow(
      "An import from a has no names",
    );
  });
});
