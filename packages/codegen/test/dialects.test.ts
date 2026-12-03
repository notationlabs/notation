import { describe, expect, it } from "vitest";
import type { Blueprint, BlueprintError, Call } from "../src/blueprint.ts";
import { writeExpression } from "../src/code.ts";
import type { Dialect, SharedFunction } from "../src/dialect.ts";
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
    .call(full);
}

// The TS of one member of the call's operation.
function memberCode(dialect: Dialect, call: Partial<Call>, name: string) {
  const code = callCode(dialect, call);
  const found = code.members.find((member) => member.name === name);
  return found && writeExpression(found.value, call.name!);
}

// The TS that a shared function returns.
const returned = (functions: SharedFunction[], name: string) => {
  const found = functions.find((fn) => fn.name === name);
  return found && writeExpression(found.returns, name);
};

describe("httpDialect", () => {
  const plain = httpDialect({ matcher: () => ({}) });

  it("defaults to the runtime at src/api/operation, without nulls or runtime params", () => {
    expect(plain.runtime).toBe("src/api/operation");
    expect(plain.nulls).toBe(false);
    expect(plain.runtimeParams).toEqual({});
  });

  it("keeps a default when an option is undefined", () => {
    const dialect = httpDialect({ matcher: () => ({}), nulls: undefined });

    expect(dialect.nulls).toBe(false);
  });

  it("reads a response member where the blueprint says it is", () => {
    expect(plain.responsePath({ name: "GET /x" } as Call, "id")).toBe("id");
  });

  it("drafts a call as an HTTP request", () => {
    expect(memberCode(plain, { name: "GET /things" }, "method")).toBe('"GET"');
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
    expect(shared([])).toEqual([]);
  });

  it("keeps a header's name whole, also when it has a dot", () => {
    const header = { path: "x.trace", field: "name", in: "header" } as const;
    const functions = shared([
      { name: "GET /a", sends: [header] },
      { name: "GET /b", sends: [header] },
    ]);

    expect(returned(functions, "headers")).toBe('{ "x.trace": name }');
  });

  it("types the parameters of the shared path and headers like their fields", () => {
    const sends = [
      { path: "count", field: "count", in: "path" },
      { path: "x-kind", field: "kind", in: "header" },
    ] as const;
    const functions = shared([
      { name: "GET /things/{count}/a", sends: [...sends] },
      { name: "GET /things/{count}/b", sends: [...sends] },
    ]);
    const params = (name: string) =>
      functions.find((fn) => fn.name === name)?.params;

    expect(params("countPath")).toEqual([{ name: "count", type: "number" }]);
    expect(returned(functions, "countPath")).toBe(
      "`/things/${encodeURIComponent(count)}`",
    );
    expect(params("headers")).toEqual([
      { name: "kind", type: '"a" | "b" | undefined' },
    ]);
  });

  it("types a header's parameter without undefined when every call requires the field", () => {
    const header = { path: "x-kind", field: "kind", in: "header" } as const;
    const functions = plain.prepare({
      blueprint: blueprintOf([
        { name: "GET /a", sends: [header], returns: [] } as unknown as Call,
        { name: "GET /b", sends: [header], returns: [] } as unknown as Call,
      ]),
      hasShared: () => true,
      fieldType: () => "string",
      requiredBy: () => true,
    }).shared;

    expect(functions[0]!.params).toEqual([{ name: "kind", type: "string" }]);
  });

  it("refuses a path parameter that calls map to fields of different types", () => {
    expect(() =>
      shared([
        {
          name: "GET /things/{id}/a",
          sends: [{ path: "id", field: "count", in: "path" }],
        },
        {
          name: "GET /things/{id}/b",
          sends: [{ path: "id", field: "name", in: "path" }],
        },
      ]),
    ).toThrow(
      'The calls map the path parameter id to fields of different types: count (number), name ("a" | "b")',
    );
  });

  it("sends a call's own headers when shared.ts doesn't export the shared headers", () => {
    const header = { path: "x-kind", field: "name", in: "header" } as const;
    const calls = [
      { name: "GET /a", sends: [header], returns: [] },
      { name: "GET /b", sends: [header], returns: [] },
    ] as unknown as Call[];
    const prepared = plain.prepare({
      blueprint: blueprintOf(calls),
      ...facts,
      hasShared: (name) => name !== "headers",
    });
    const headers = prepared
      .call(calls[0]!)
      .members.find((member) => member.name === "headers")!;

    expect(writeExpression(headers.value, "GET /a")).toBe(
      '{ "x-kind": input.name }',
    );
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

    expect(memberCode(cloudflare, call, "body")).toBe(
      "{ names: [input.name], }",
    );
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

    expect(memberCode(aws, call, "input")).toBe("{ names: [input.name], }");
  });

  it("refuses a member sent to every entry of a list", () => {
    const call = {
      name: "DescribeThings",
      sends: [{ path: "names[]", field: "name" }],
    } as Partial<Call>;

    expect(() => memberCode(aws, call, "input")).toThrow(
      "DescribeThings sends names[], but [] means every entry of a list",
    );
  });

  it("returns the SDK output as it is", () => {
    expect(aws.responsePath({} as Call, "logGroups[].arn")).toBe(
      "logGroups[].arn",
    );
  });
});
