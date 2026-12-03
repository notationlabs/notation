import { describe, expect, it } from "vitest";
import type { Blueprint, BlueprintError, Call } from "../src/blueprint.ts";
import type { Dialect } from "../src/dialect.ts";
import { aws } from "../src/dialects/aws.ts";
import { cloudflare } from "../src/dialects/cloudflare.ts";
import { httpDialect } from "../src/dialects/http.ts";

const field = { name: "name", type: "string", role: "input", notes: [] };

function blueprintOf(calls: Call[], service = "CloudWatch Logs") {
  return {
    service,
    fields: [field],
    calls,
    errors: [],
  } as unknown as Blueprint;
}

const facts = {
  hasShared: () => true,
  fieldType: () => "string",
  requiredBy: () => false,
};

// The code of a call, in a blueprint that has only that call.
function callCode(dialect: Dialect, call: Partial<Call>) {
  const full = { sends: [], returns: [], ...call } as Call;
  return dialect
    .prepare({ blueprint: blueprintOf([full]), ...facts })
    .call(full, "Input");
}

describe("httpDialect", () => {
  const plain = httpDialect({ matcher: () => ({}) });

  it("defaults to the runtime at src/api/operation, without nulls or runtime params", () => {
    expect(plain.runtime).toBe("src/api/operation");
    expect(plain.nulls).toBe(false);
    expect(plain.runtimeParams).toEqual({});
  });

  it("reads a response member where the blueprint says it is", () => {
    expect(plain.responsePath({ name: "GET /x" } as Call, "id")).toBe("id");
  });

  it("drafts a call as an HTTP request", () => {
    expect(callCode(plain, { name: "GET /things" }).members).toContainEqual([
      "method",
      '"GET"',
    ]);
  });
});

describe("the shared code of an HTTP dialect", () => {
  const plain = httpDialect({ matcher: () => ({}) });
  const shared = (calls: Partial<Call>[]) =>
    plain.prepare({
      blueprint: blueprintOf(
        calls.map((call) => ({ sends: [], returns: [], ...call }) as Call),
      ),
      hasShared: () => true,
      fieldType: (path) => (path === "count" ? "number" : '"a" | "b"'),
      requiredBy: () => false,
    }).shared;

  it("has no shared code for a blueprint without calls", () => {
    expect(shared([]).size).toBe(0);
  });

  it("keeps a header's name whole, also when it has a dot", () => {
    const header = { path: "x.trace", field: "name", in: "header" } as const;
    const code = shared([
      { name: "GET /a", sends: [header] },
      { name: "GET /b", sends: [header] },
    ]).get("headers");

    expect(code).toContain('"x.trace": name');
  });

  it("types the parameters of the shared path and headers like their fields", () => {
    const sends = [
      { path: "count", field: "count", in: "path" },
      { path: "x-kind", field: "kind", in: "header" },
    ] as const;
    const code = shared([
      { name: "GET /things/{count}/a", sends: [...sends] },
      { name: "GET /things/{count}/b", sends: [...sends] },
    ]);

    expect(code.get("countPath")).toContain("(count: number) =>");
    expect(code.get("headers")).toContain('(kind: "a" | "b" | undefined) =>');
  });
});

describe("the Cloudflare dialect", () => {
  it("refuses a response member outside the envelope's result", () => {
    expect(() =>
      cloudflare.responsePath({ name: "GET /x" } as Call, "errors"),
    ).toThrow("GET /x returns errors outside the envelope's result");
  });

  it("refuses an error code that isn't a number", () => {
    const error = { code: "BucketNotFound", kind: "not found" };

    expect(() =>
      cloudflare.matcher(error as BlueprintError, undefined),
    ).toThrow("The Cloudflare error code BucketNotFound is not a number");
  });

  it("refuses a call that isn't an HTTP method and path", () => {
    expect(() => callCode(cloudflare, { name: "GetThing" })).toThrow(
      "GetThing is not an HTTP method and path",
    );
  });

  it("refuses a multipart body", () => {
    const call = {
      name: "PUT /x",
      sends: [{ path: "file", field: "name", in: "part" }],
    } as Partial<Call>;

    expect(() => callCode(cloudflare, call)).toThrow(
      "PUT /x sends a multipart body, which the generator doesn't build",
    );
  });

  it("sends a member as an entry of a list in the body", () => {
    const call = {
      name: "POST /things",
      sends: [{ path: "names[0]", field: "name" }],
    } as Partial<Call>;

    expect(callCode(cloudflare, call).members).toContainEqual([
      "body",
      "(input: Input) => ({ names: [input.name], })",
    ]);
  });

  it("refuses a list position in the query", () => {
    const call = {
      name: "GET /things",
      sends: [{ path: "names[0]", field: "name", in: "query" }],
    } as Partial<Call>;

    expect(() => callCode(cloudflare, call)).toThrow(
      "GET /things sends names[0] in the query, where a list position has no meaning",
    );
  });

  it("imports query from @notation/resource for a call with a query", () => {
    const call = {
      name: "GET /x",
      sends: [{ path: "name", field: "name", in: "query" }],
    } as Partial<Call>;

    expect(callCode(cloudflare, call).imports).toEqual([
      { from: "@notation/resource", names: ["query"] },
    ]);
  });
});

describe("the AWS dialect", () => {
  it("refuses a service whose SDK package it doesn't know, before it drafts a call", () => {
    expect(() =>
      aws.prepare({
        blueprint: blueprintOf([], "Simple Queue Service"),
        ...facts,
      }),
    ).toThrow(
      "The AWS dialect doesn't know the SDK package of Simple Queue Service",
    );
  });

  it("refuses a call that isn't an AWS operation name", () => {
    expect(() => callCode(aws, { name: "GET /x" })).toThrow(
      "GET /x is not the name of an AWS API operation",
    );
  });

  it("refuses a member in a header, which an SDK command doesn't have", () => {
    const call = {
      name: "CreateThing",
      sends: [{ path: "x-name", field: "name", in: "header" }],
    } as Partial<Call>;

    expect(() => callCode(aws, call)).toThrow(
      "CreateThing sends x-name in the header, which an SDK command doesn't have",
    );
  });

  it("sends a member as an entry of a list", () => {
    const call = {
      name: "DescribeThings",
      sends: [{ path: "names[0]", field: "name" }],
    } as Partial<Call>;

    expect(callCode(aws, call).members).toContainEqual([
      "input",
      "(input: Input) => ({ names: [input.name], })",
    ]);
  });

  it("refuses a member sent to every entry of a list", () => {
    const call = {
      name: "DescribeThings",
      sends: [{ path: "names[]", field: "name" }],
    } as Partial<Call>;

    expect(() => callCode(aws, call)).toThrow(
      "DescribeThings sends names[], but [] means every entry of a list",
    );
  });

  it("returns the SDK output as it is", () => {
    expect(aws.responsePath({} as Call, "logGroups[].arn")).toBe(
      "logGroups[].arn",
    );
  });
});
