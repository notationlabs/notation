import { describe, expect, it } from "vitest";
import { FieldIndex, type Blueprint, type Call } from "../src/blueprint.ts";
import type { CallContext } from "../src/dialect.ts";
import { aws } from "../src/dialects/aws.ts";
import { cloudflare } from "../src/dialects/cloudflare.ts";

const field = { name: "name", type: "string", role: "input", notes: [] };

function context(call: Partial<Call>, service = "CloudWatch Logs") {
  const full = { sends: [], returns: [], ...call } as Call;
  const blueprint = {
    service,
    fields: [field],
    calls: [full],
    errors: [],
  } as unknown as Blueprint;
  return {
    blueprint,
    index: new FieldIndex(blueprint),
    call: full,
    inputType: "Input",
    sharedNames: new Set<string>(),
  } satisfies CallContext;
}

describe("the Cloudflare dialect", () => {
  it("refuses a response member outside the envelope's result", () => {
    expect(() =>
      cloudflare.responsePath({ name: "GET /x" } as Call, "errors"),
    ).toThrow("GET /x returns errors outside the envelope's result");
  });

  it("refuses a call that isn't an HTTP method and path", () => {
    expect(() => cloudflare.call(context({ name: "GetThing" }))).toThrow(
      "GetThing is not an HTTP method and path",
    );
  });

  it("refuses a multipart body", () => {
    const call = {
      name: "PUT /x",
      sends: [{ path: "file", field: "name", in: "part" }],
    } as Partial<Call>;

    expect(() => cloudflare.call(context(call))).toThrow(
      "PUT /x sends a multipart body, which the generator doesn't build",
    );
  });

  it("sends a member as an entry of a list in the body", () => {
    const call = {
      name: "POST /things",
      sends: [{ path: "names[0]", field: "name" }],
    } as Partial<Call>;

    expect(cloudflare.call(context(call)).members).toContain(
      "  body: (input: Input) => ({ names: [input.name], }),",
    );
  });

  it("refuses a list position in the query", () => {
    const call = {
      name: "GET /things",
      sends: [{ path: "names[0]", field: "name", in: "query" }],
    } as Partial<Call>;

    expect(() => cloudflare.call(context(call))).toThrow(
      "GET /things sends names[0] in the query, where a list position has no meaning",
    );
  });

  it("imports query from @notation/resource for a call with a query", () => {
    const call = {
      name: "GET /x",
      sends: [{ path: "name", field: "name", in: "query" }],
    } as Partial<Call>;

    expect(cloudflare.call(context(call)).imports).toEqual([
      'import { query } from "@notation/resource";',
    ]);
  });
});

describe("the AWS dialect", () => {
  it("refuses a service whose SDK package it doesn't know", () => {
    expect(() =>
      aws.call(context({ name: "CreateQueue" }, "Simple Queue Service")),
    ).toThrow(
      "The AWS dialect doesn't know the SDK package of Simple Queue Service",
    );
  });

  it("refuses a call that isn't an AWS operation name", () => {
    expect(() => aws.call(context({ name: "GET /x" }))).toThrow(
      "GET /x is not the name of an AWS API operation",
    );
  });

  it("refuses a member in a header, which an SDK command doesn't have", () => {
    const call = {
      name: "CreateThing",
      sends: [{ path: "x-name", field: "name", in: "header" }],
    } as Partial<Call>;

    expect(() => aws.call(context(call))).toThrow(
      "CreateThing sends x-name in the header, which an SDK command doesn't have",
    );
  });

  it("sends a member as an entry of a list", () => {
    const call = {
      name: "DescribeThings",
      sends: [{ path: "names[0]", field: "name" }],
    } as Partial<Call>;

    expect(aws.call(context(call)).members).toContain(
      "  input: (input: Input) => ({ names: [input.name], }),",
    );
  });

  it("refuses a member sent to every entry of a list", () => {
    const call = {
      name: "DescribeThings",
      sends: [{ path: "names[]", field: "name" }],
    } as Partial<Call>;

    expect(() => aws.call(context(call))).toThrow(
      "DescribeThings sends names[], but [] means every entry of a list",
    );
  });

  it("returns the SDK output as it is", () => {
    expect(aws.responsePath({} as Call, "logGroups[].arn")).toBe(
      "logGroups[].arn",
    );
  });
});
