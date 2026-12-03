import { describe, expect, it } from "vitest";
import type { Blueprint, Call } from "../src/blueprint.ts";
import type { Encoding, SharedFunction } from "../src/encoding.ts";
import { encodingOf } from "../src/encodings/index.ts";
import { importsOf, writeExpression } from "../src/expr.ts";
import { aws as awsFacts } from "./fixtures/dialects.ts";

const http = encodingOf({ encoding: { kind: "http" }, errorCode: "number" });
const aws = encodingOf(awsFacts);

const field = { name: "name", type: "string", role: "input", notes: [] };

function blueprintOf(calls: Call[], service = "CloudWatch Logs") {
  return {
    service,
    fields: [field],
    calls,
    errors: [],
  } as unknown as Blueprint;
}

const fields = {
  fieldType: () => "string",
  requiredBy: () => false,
};

// The members of a call, in a blueprint that has only that call. shared.ts
// exports every shared function.
function callMembers(encoding: Encoding, call: Partial<Call>) {
  const full = { sends: [], returns: [], ...call } as Call;
  const prepared = encoding({ blueprint: blueprintOf([full]), ...fields });
  return prepared.call(full, new Set(prepared.shared.map((fn) => fn.name)));
}

// The TS of one member of the call's operation.
function memberCode(encoding: Encoding, call: Partial<Call>, name: string) {
  const found = callMembers(encoding, call).find(
    (member) => member.name === name,
  );
  return found && writeExpression(found.value, call.name!);
}

// The TS that a shared function returns.
const returned = (functions: SharedFunction[], name: string) => {
  const found = functions.find((fn) => fn.name === name);
  return found && writeExpression(found.returns, name);
};

describe("the HTTP encoding", () => {
  it("drafts a call as an HTTP request", () => {
    expect(memberCode(http, { name: "GET /things" }, "method")).toBe('"GET"');
  });

  it("refuses a call that isn't an HTTP method and path", () => {
    expect(() => callMembers(http, { name: "GetThing" })).toThrow(
      "GetThing is not an HTTP method and path",
    );
  });

  it("refuses a multipart body", () => {
    const call = {
      name: "PUT /x",
      sends: [{ path: "file", field: "name", in: "part" }],
    } as Partial<Call>;

    expect(() => callMembers(http, call)).toThrow(
      "PUT /x sends a multipart body, which the generator doesn't build",
    );
  });

  it("sends a member as an entry of a list in the body", () => {
    const call = {
      name: "POST /things",
      sends: [{ path: "names[0]", field: "name" }],
    } as Partial<Call>;

    expect(memberCode(http, call, "body")).toBe("{ names: [input.name], }");
  });

  it("refuses a list position in the query", () => {
    const call = {
      name: "GET /things",
      sends: [{ path: "names[0]", field: "name", in: "query" }],
    } as Partial<Call>;

    expect(() => callMembers(http, call)).toThrow(
      "GET /things sends names[0] in the query, where a list position has no meaning",
    );
  });

  it("imports query from @notation/resource for a call with a query", () => {
    const call = {
      name: "GET /x",
      sends: [{ path: "name", field: "name", in: "query" }],
    } as Partial<Call>;

    const imports = callMembers(http, call).flatMap((member) =>
      importsOf(member.value),
    );

    expect(imports).toEqual([{ from: "@notation/resource", names: ["query"] }]);
  });
});

describe("the shared code of the HTTP encoding", () => {
  const shared = (calls: Partial<Call>[]) =>
    http({
      blueprint: blueprintOf(
        calls.map((call) => ({ sends: [], returns: [], ...call }) as Call),
      ),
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
    const functions = http({
      blueprint: blueprintOf([
        { name: "GET /a", sends: [header], returns: [] } as unknown as Call,
        { name: "GET /b", sends: [header], returns: [] } as unknown as Call,
      ]),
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

  it("sends the shared headers only when shared.ts exports them", () => {
    const header = { path: "x-kind", field: "name", in: "header" } as const;
    const calls = [
      { name: "GET /a", sends: [header], returns: [] },
      { name: "GET /b", sends: [header], returns: [] },
    ] as unknown as Call[];
    const prepared = http({ blueprint: blueprintOf(calls), ...fields });
    const headers = (available: string[]) => {
      const found = prepared
        .call(calls[0]!, new Set(available))
        .find((member) => member.name === "headers")!;
      return writeExpression(found.value, "GET /a");
    };

    expect(headers(["headers"])).toBe("shared.headers(input.name)");
    expect(headers([])).toBe('{ "x-kind": input.name }');
  });
});

describe("the AWS SDK encoding", () => {
  it("refuses a service that the dialect has no SDK package for, before it drafts a call", () => {
    expect(() =>
      aws({ blueprint: blueprintOf([], "Simple Queue Service"), ...fields }),
    ).toThrow(
      "The package's dialect has no SDK package for Simple Queue Service",
    );
  });

  it("refuses a call that isn't an AWS operation name", () => {
    expect(() => callMembers(aws, { name: "GET /x" })).toThrow(
      "GET /x is not the name of an AWS API operation",
    );
  });

  it("refuses a member in a header, which an SDK command doesn't have", () => {
    const call = {
      name: "CreateThing",
      sends: [{ path: "x-name", field: "name", in: "header" }],
    } as Partial<Call>;

    expect(() => callMembers(aws, call)).toThrow(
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
});
