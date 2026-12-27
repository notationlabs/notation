import { describe, expect, it } from "vitest";
import { camel, importLines, literal, wordsToKey } from "../src/code.ts";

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

  it("sends a path that two places send once", () => {
    expect(
      literal([
        ["input.zone", "zone_id"],
        ["input.zone", "zone_id"],
      ]),
    ).toBe("{ zone_id: input.zone, }");
  });

  it("refuses a list without each position from 0", () => {
    expect(() =>
      literal(
        [
          ["input.a", "names[0]"],
          ["input.c", "names[2]"],
        ],
        "Describe",
      ),
    ).toThrow(
      "Describe sends the positions 0, 2 of names, but a list must have each position from 0",
    );
    expect(() => literal([["input.b", "names[1]"]])).toThrow(
      "sends the position 1 of names",
    );
  });

  it("refuses a name that is both a value and an object", () => {
    expect(() =>
      literal(
        [
          ["input.a", "x"],
          ["input.b", "x.b"],
        ],
        "Describe",
      ),
    ).toThrow("Describe sends x as a value, and also x.b inside it");
    expect(() =>
      literal(
        [
          ["input.b", "x.b"],
          ["input.a", "x"],
        ],
        "Describe",
      ),
    ).toThrow("Describe sends x as a value, and also values inside it");
  });

  it("refuses a value that has both names and positions", () => {
    expect(() =>
      literal(
        [
          ["input.a", "x[0]"],
          ["input.b", "x.b"],
        ],
        "Describe",
      ),
    ).toThrow("Describe sends x.b, which gives x both names and positions");
    expect(() => literal([["input.a", "[0]"]], "Describe")).toThrow(
      "Describe sends [0], which gives the request both names and positions",
    );
  });

  it("refuses two values at one path", () => {
    expect(() =>
      literal(
        [
          ["input.a", "x"],
          ["input.b", "x"],
        ],
        "Describe",
      ),
    ).toThrow("Describe sends two values at x");
  });

  it("refuses [], which means every entry of a list", () => {
    expect(() => literal([["input.a", "names[]"]], "Describe")).toThrow(
      "Describe sends names[], but [] means every entry of a list",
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

describe("camel", () => {
  it("lowers the first letter of a class name", () => {
    expect(camel("CloudWatchLogs")).toBe("cloudWatchLogs");
    expect(camel("Lambda")).toBe("lambda");
  });

  it("lowers a leading acronym", () => {
    expect(camel("IAM")).toBe("iam");
    expect(camel("SQS")).toBe("sqs");
    expect(camel("APIGatewayV2")).toBe("apiGatewayV2");
    expect(camel("S3Bucket")).toBe("s3Bucket");
  });
});

describe("wordsToKey", () => {
  it("makes a key of a name with spaces", () => {
    expect(wordsToKey("D1 Database")).toBe("d1Database");
    expect(wordsToKey("User API token")).toBe("userAPIToken");
  });

  it("keeps the words of a name without spaces", () => {
    expect(wordsToKey("LogGroup")).toBe("logGroup");
  });
});
