import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AwsAlreadyExistsError,
  AwsError,
  AwsInvalidInputError,
  AwsNetworkError,
  AwsNotFoundError,
  type ErrorEntry,
} from "@notation/blueprints-aws-apigatewayv2";
import {
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  validateValues,
  ValueValidationError,
} from "@notation/resource";
import { createPlan } from "@notation/reconciler";
import { MemoryStateBackend } from "@notation/state";
import { apiGatewayV2Client } from "src/resources/utils/aws-clients";
import { Api } from "src/resources/api-gateway/api";
import { RouteAuth } from "src/resources/api-gateway/auth";
import { LambdaIntegration } from "src/resources/api-gateway/lambda-integration";
import { Route } from "src/resources/api-gateway/route";
import { Stage } from "src/resources/api-gateway/stage";
import { awsSession } from "../aws-session";

vi.mock("src/resources/context", () => ({
  getAwsAccountId: async () => "123456789012",
}));

const methods = [
  "createApi",
  "getApi",
  "getApis",
  "updateApi",
  "deleteApi",
  "deleteCorsConfiguration",
  "createStage",
  "getStage",
  "updateStage",
  "deleteStage",
  "deleteAccessLogSettings",
  "deleteRouteSettings",
  "createRoute",
  "getRoute",
  "getRoutes",
  "updateRoute",
  "deleteRoute",
  "deleteRouteRequestParameter",
  "createIntegration",
  "getIntegration",
  "updateIntegration",
  "deleteIntegration",
  "createAuthorizer",
  "getAuthorizer",
  "getAuthorizers",
  "updateAuthorizer",
  "deleteAuthorizer",
  "tagResource",
  "untagResource",
] as const;

type Method = (typeof methods)[number];

/**
 * Replaces the methods of the API Gateway client. A method answers with what
 * its function in `answers` returns or throws, or with `{}`. Returns the
 * calls that were made, in order.
 */
function mockClient(
  answers: Partial<Record<Method, (input: any) => unknown>> = {},
) {
  const apiGatewayV2 = apiGatewayV2Client();
  const calls: { method: Method; input: any }[] = [];
  for (const method of methods) {
    vi.spyOn(apiGatewayV2 as Record<Method, any>, method).mockImplementation(
      async (input: unknown) => {
        calls.push({ method, input });
        return answers[method] ? answers[method](input) : {};
      },
    );
  }
  return calls;
}

/**
 * Makes the error that the client's method for `call` throws for an answer
 * that matched `matched`, as the client would.
 */
function awsError(
  Class: typeof AwsError,
  call: string,
  details: { code: string; message: string; status?: number },
  matched?: ErrorEntry,
): AwsError {
  return new Class({
    service: "apigatewayv2",
    call,
    status: 400,
    ...details,
    matched,
  });
}

function notFound(call: string): AwsError {
  return awsError(
    AwsNotFoundError,
    call,
    { code: "NotFoundException", message: "Not found", status: 404 },
    { kind: "not found", code: "NotFoundException" },
  );
}

function networkError(call: string): AwsError {
  return new AwsNetworkError({
    service: "apigatewayv2",
    call,
    message: `${call} failed before AWS answered: socket hang up`,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("API Gateway API", () => {
  const api = new Api("api", {
    config: { ProtocolType: "HTTP" },
  });
  const params = { Name: "app", ProtocolType: "HTTP" } as const;

  it("creates the API and returns its ID", async () => {
    const calls = mockClient({ createApi: () => ({ ApiId: "api-1" }) });

    await expect(api.create(params)).resolves.toEqual({ ApiId: "api-1" });
    expect(calls).toEqual([{ method: "createApi", input: params }]);
  });

  it("reports a create that failed before AWS answered as unknown", async () => {
    mockClient({
      createApi: () => {
        throw networkError("CreateApi");
      },
    });

    await expect(api.create(params)).rejects.toSatisfy(
      ResourceCreationUnknownError.is,
    );
  });

  it("fails a create that AWS refused with its error unchanged", async () => {
    const error = awsError(
      AwsInvalidInputError,
      "CreateApi",
      { code: "BadRequestException", message: "Invalid API name specified" },
      { kind: "invalid input", code: "BadRequestException" },
    );
    mockClient({
      createApi: () => {
        throw error;
      },
    });

    await expect(api.create(params)).rejects.toBe(error);
  });

  it("finds the API with the name on a later page", async () => {
    mockClient({
      getApis: ({ NextToken }) =>
        NextToken
          ? { Items: [{ ApiId: "api-1", Name: "app" }] }
          : { Items: [{ ApiId: "other", Name: "other" }], NextToken: "p2" },
    });

    await expect(api.find!(params)).resolves.toEqual({ ApiId: "api-1" });
  });

  it("reports no API when none has the name", async () => {
    mockClient({ getApis: () => ({ Items: [{ ApiId: "o", Name: "other" }] }) });

    await expect(api.find!(params)).rejects.toSatisfy(ResourceNotFoundError.is);
  });

  it("fails to find the API when several have the name, and names them", async () => {
    mockClient({
      getApis: ({ NextToken }) =>
        NextToken
          ? { Items: [{ ApiId: "api-2", Name: "app" }] }
          : { Items: [{ ApiId: "api-1", Name: "app" }], NextToken: "p2" },
    });

    const found = api.find!(params);

    await expect(found).rejects.toThrow(
      "Found 2 resources for API Gateway API named app, so cannot tell " +
        "which one to use: api-1, api-2. Delete all but one.",
    );
    await expect(found).rejects.not.toSatisfy(ResourceNotFoundError.is);
  });

  it("reads an API in the shape its validators accept", async () => {
    mockClient({
      getApi: () => ({
        ApiId: "api-1",
        ApiEndpoint: "https://api-1.execute-api.eu-west-2.amazonaws.com",
        ApiKeySelectionExpression: "$request.header.x-api-key",
        CreatedDate: new Date("2026-07-22T00:00:00.000Z"),
        DisableExecuteApiEndpoint: false,
        IpAddressType: "ipv4",
        Name: "app",
        ProtocolType: "HTTP",
        RouteSelectionExpression: "$request.method $request.path",
        CorsConfiguration: { AllowOrigins: ["*"], MaxAge: 300 },
        Tags: { team: "web", "notation:create-token": "hash" },
      }),
    });
    const result = await api.read!({ ApiId: "api-1" });

    expect(() =>
      validateValues(api, api.toResult(result), "read"),
    ).not.toThrow();
    expect(result.ExecuteApiSourceArn).toBe(
      "arn:aws:execute-api:us-west-2:123456789012:api-1/*/*",
    );
    expect((result as { Tags: unknown }).Tags).toEqual({ team: "web" });
  });

  it("reads the tags without the create token tag of an earlier version", async () => {
    mockClient({
      getApi: () => ({
        ApiId: "api-1",
        Tags: { "notation:create-token": "h" },
      }),
    });

    const result = await api.read!({ ApiId: "api-1" });

    expect((result as { Tags: unknown }).Tags).toBeUndefined();
  });

  it("reports a missing API as not found", async () => {
    mockClient({
      getApi: () => {
        throw notFound("GetApi");
      },
    });

    await expect(api.read!({ ApiId: "api-1" })).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });

  it("rejects a protocol type that API Gateway does not have", () => {
    expect(
      () =>
        new Api("bad-api", {
          config: { Name: "app", ProtocolType: "GRPC" } as any,
        }),
    ).toThrow(ValueValidationError);
  });

  it("removes a description that config no longer sets", async () => {
    const calls = mockClient();

    await api.update!(
      { ApiId: "api-1" },
      { Description: undefined } as any,
      params,
      {} as any,
    );

    expect(calls).toEqual([
      {
        method: "updateApi",
        input: expect.objectContaining({ ApiId: "api-1", Description: "" }),
      },
    ]);
  });

  it("changes the tags with the API's ARN, without an update of the API", async () => {
    vi.stubEnv("AWS_REGION", "eu-north-1");
    const calls = mockClient({
      getApi: () => ({
        Tags: JSON.parse(
          '{"a":"1","b":"2","__proto__":"3","notation:create-token":"hash"}',
        ),
      }),
    });
    const Tags = { a: "3" };

    await api.update!(
      { ApiId: "api-1" },
      { Tags } as any,
      { ...params, Tags },
      {} as any,
    );

    const ResourceArn = "arn:aws:apigateway:eu-north-1::/apis/api-1";
    expect(calls).toEqual([
      { method: "getApi", input: { ApiId: "api-1" } },
      {
        method: "untagResource",
        input: { ResourceArn, TagKeys: ["b", "__proto__"] },
      },
      { method: "tagResource", input: { ResourceArn, Tags } },
    ]);
  });

  it("removes every tag that config no longer sets", async () => {
    vi.stubEnv("AWS_REGION", "eu-north-1");
    const calls = mockClient({ getApi: () => ({ Tags: { a: "1" } }) });

    await api.update!(
      { ApiId: "api-1" },
      { Tags: undefined } as any,
      params,
      {} as any,
    );

    expect(calls.slice(1)).toEqual([
      {
        method: "untagResource",
        input: {
          ResourceArn: "arn:aws:apigateway:eu-north-1::/apis/api-1",
          TagKeys: ["a"],
        },
      },
    ]);
  });

  it("deletes the CORS configuration before an update that removes one of its members", async () => {
    const calls = mockClient({
      getApi: () => ({
        CorsConfiguration: { AllowOrigins: ["*"], MaxAge: 60 },
      }),
    });
    const CorsConfiguration = { AllowOrigins: ["*"] };

    await api.update!(
      { ApiId: "api-1" },
      { CorsConfiguration } as any,
      { ...params, CorsConfiguration },
      {} as any,
    );

    expect(calls.map(({ method }) => method)).toEqual([
      "getApi",
      "deleteCorsConfiguration",
      "updateApi",
    ]);
    expect(calls[2]!.input.CorsConfiguration).toEqual(CorsConfiguration);
  });

  it("keeps the CORS configuration when an update only adds to it", async () => {
    const calls = mockClient({
      getApi: () => ({ CorsConfiguration: { AllowOrigins: ["*"] } }),
    });
    const CorsConfiguration = { AllowOrigins: ["*"], MaxAge: 60 };

    await api.update!(
      { ApiId: "api-1" },
      { CorsConfiguration } as any,
      { ...params, CorsConfiguration },
      {} as any,
    );

    expect(calls.map(({ method }) => method)).toEqual(["getApi", "updateApi"]);
  });

  it("deletes the CORS configuration that config no longer sets", async () => {
    const calls = mockClient({
      getApi: () => ({ CorsConfiguration: { AllowOrigins: ["*"] } }),
    });

    await api.update!(
      { ApiId: "api-1" },
      { CorsConfiguration: undefined } as any,
      params,
      {} as any,
    );

    expect(calls.map(({ method }) => method)).toEqual([
      "getApi",
      "deleteCorsConfiguration",
      "updateApi",
    ]);
  });

  it("deletes an API that is gone without an error", async () => {
    mockClient({
      deleteApi: () => {
        throw notFound("DeleteApi");
      },
    });

    await expect(
      api.delete({ ApiId: "api-1" }, {} as any),
    ).resolves.toBeUndefined();
  });
});

describe("API Gateway API values", () => {
  const params = { Name: "app", ProtocolType: "HTTP" } as const;
  const declare = (config: object) => () =>
    new Api("api", { config: { ProtocolType: "HTTP", ...config } as any });
  const tags = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, "v"]));

  it.each([
    ["a tag key that starts with aws:", "Tags", { Tags: { "AWS:x": "" } }],
    ["an empty tag key", "Tags", { Tags: { "": "v" } }],
    ["a tag key of 129", "Tags", { Tags: { ["k".repeat(129)]: "" } }],
    ["a tag value of 257", "Tags", { Tags: { k: "v".repeat(257) } }],
    ["51 tags", "Tags", { Tags: tags(51) }],
    [
      "credentials with every origin",
      "CorsConfiguration",
      {
        CorsConfiguration: {
          AllowCredentials: true,
          AllowOrigins: ["https://a.example", "*"],
        },
      },
    ],
  ])("refuses %s when it is declared", (_, field, config) => {
    expect(declare(config)).toThrow(`Invalid ${field}`);
  });

  it.each([
    ["a tag at the limits", { Tags: { ["k".repeat(128)]: "v".repeat(256) } }],
    ["50 tags, one of them empty", { Tags: { ...tags(49), empty: "" } }],
    [
      "credentials with every https origin",
      {
        CorsConfiguration: {
          AllowCredentials: true,
          AllowOrigins: ["https://*"],
        },
      },
    ],
  ])("accepts %s", (_, config) => {
    expect(declare(config)).not.toThrow();
  });

  it("sets the fields of an HTTP API that config no longer sets back to those of a new API", async () => {
    const calls = mockClient();

    await new Api("api", { config: { ProtocolType: "HTTP" } }).update!(
      { ApiId: "api-1" },
      {
        ApiKeySelectionExpression: undefined,
        DisableExecuteApiEndpoint: undefined,
        DisableSchemaValidation: undefined,
        RouteSelectionExpression: undefined,
      } as any,
      params,
      {} as any,
    );

    expect(calls[0]!.input).toEqual({
      ApiId: "api-1",
      Name: "app",
      DisableExecuteApiEndpoint: false,
      RouteSelectionExpression: "$request.method $request.path",
    });
  });

  it("sets the fields of a WebSocket API that config no longer sets back to those of a new API", async () => {
    const calls = mockClient();
    const RouteSelectionExpression = "$request.body.action";

    await new Api("api", { config: { ProtocolType: "WEBSOCKET" } }).update!(
      { ApiId: "api-1" },
      {
        ApiKeySelectionExpression: undefined,
        DisableSchemaValidation: undefined,
      } as any,
      { Name: "app", ProtocolType: "WEBSOCKET", RouteSelectionExpression },
      {} as any,
    );

    expect(calls[0]!.input).toEqual({
      ApiId: "api-1",
      Name: "app",
      ApiKeySelectionExpression: "$request.header.x-api-key",
      DisableSchemaValidation: false,
      RouteSelectionExpression,
    });
  });
});

describe("API Gateway API drift", () => {
  // API Gateway changes the letter case, and leaves out an empty list.
  const CorsConfiguration = {
    AllowHeaders: ["X-Team", "Content-Type"],
    AllowMethods: ["get", "POST"],
    AllowOrigins: ["https://Shop.example"],
    ExposeHeaders: [],
    MaxAge: 60,
  };
  const storedCors = {
    AllowHeaders: ["x-team", "content-type"],
    AllowMethods: ["GET", "POST"],
    AllowOrigins: ["https://shop.example"],
    MaxAge: 60,
  };

  it.each([
    ["no Tags", {}, "noop"],
    ["empty Tags", { Tags: {} }, "noop"],
    [
      "CORS lists that API Gateway stores in another form",
      { CorsConfiguration },
      "noop",
    ],
    [
      "a CORS header that the API doesn't have",
      {
        CorsConfiguration: { ...CorsConfiguration, AllowHeaders: ["X-Team"] },
      },
      "drift-update",
    ],
    [
      "a CORS list that config leaves empty and the API has",
      {
        CorsConfiguration: { ...CorsConfiguration, AllowMethods: [] },
      },
      "drift-update",
    ],
  ])("plans an API with %s", async (_name, extra, decision) => {
    const config = { ProtocolType: "HTTP" as const, ...extra };
    const api = new Api("api", { config });
    const params = { ...(await api.getParams()), Name: "app" };
    mockClient({
      getApi: () => ({
        ApiId: "api-1",
        Name: "app",
        ProtocolType: "HTTP",
        CorsConfiguration: storedCors,
        Tags: { "notation:create-token": "hash" },
      }),
    });

    const plan = await createPlan({
      ...awsSession,
      app: "app",
      stage: "test",
      resources: [api],
      state: new MemoryStateBackend({
        "aws:api:api": {
          version: 1,
          id: "aws:api:api",
          type: Api.type,
          provider: "test",
          config,
          params,
          output: { ...params, ApiId: "api-1" },
          lastOperation: "create",
          lastOperationAt: "2026-07-22T00:00:00.000Z",
        },
      }),
    });

    expect(plan.nodes[0]).toMatchObject({ decision });
  });
});

describe("API Gateway stage drift", () => {
  it.each([
    [
      "an HTTP API with one throttling limit",
      { ThrottlingBurstLimit: 10 },
      {
        DetailedMetricsEnabled: false,
        ThrottlingBurstLimit: 10,
        ThrottlingRateLimit: 10000,
      },
    ],
    [
      "a WebSocket API with detailed metrics",
      { DetailedMetricsEnabled: true },
      {
        DataTraceEnabled: false,
        DetailedMetricsEnabled: true,
        LoggingLevel: "OFF",
      },
    ],
  ])(
    "reports no drift for the default route settings of a stage of %s",
    async (_name, DefaultRouteSettings, read) => {
      const api = new Api("api", { config: { ProtocolType: "HTTP" } });
      const stage = new Stage("stage", {
        config: { StageName: "$default", DefaultRouteSettings },
        dependencies: { api },
      });
      const apiParams = { ProtocolType: "HTTP", Name: "app" };
      const stageParams = {
        StageName: "$default",
        ApiId: "api-1",
        DefaultRouteSettings,
      };
      mockClient({
        getApi: () => ({ ApiId: "api-1", ...apiParams }),
        getStage: () => ({ StageName: "$default", DefaultRouteSettings: read }),
      });
      const record = (
        id: string,
        type: string,
        params: Record<string, unknown>,
        output: Record<string, unknown>,
      ) => ({
        version: 1,
        id,
        type,
        provider: "test",
        config: params,
        params,
        output,
        lastOperation: "create",
        lastOperationAt: "2026-07-22T00:00:00.000Z",
      });

      const plan = await createPlan({
        ...awsSession,
        app: "app",
        stage: "test",
        resources: [api, stage],
        state: new MemoryStateBackend({
          "aws:api:api": record("aws:api:api", Api.type, apiParams, {
            ...apiParams,
            ApiId: "api-1",
          }),
          "aws:api-stage:stage": record(
            "aws:api-stage:stage",
            Stage.type,
            stageParams,
            stageParams,
          ),
        } as any),
      });

      expect(
        plan.nodes.find((node) => node.id === "aws:api-stage:stage"),
      ).toMatchObject({
        decision: "noop",
      });
    },
  );

  it("reads a default route setting that was changed outside notation, so that deploy resets it", async () => {
    mockClient({
      getStage: () => ({
        DefaultRouteSettings: {
          DetailedMetricsEnabled: true,
          ThrottlingBurstLimit: 10,
          ThrottlingRateLimit: 10000,
        },
      }),
    });
    const stage = new Stage("stage", {
      config: { StageName: "$default" } as any,
      dependencies: {} as any,
    });
    const key = { ApiId: "api-1", StageName: "$default" };

    const read = (await stage.read!(key, undefined, {
      ...key,
      DefaultRouteSettings: { ThrottlingBurstLimit: 10 },
    })) as Record<string, unknown>;

    expect(read.DefaultRouteSettings).toEqual({
      DetailedMetricsEnabled: true,
      ThrottlingBurstLimit: 10,
    });
  });

  it("leaves out of a route's settings the throttling limit that API Gateway fills in, only when config sets the other limit", async () => {
    mockClient({
      getStage: () => ({
        RouteSettings: {
          "GET /rate": { ThrottlingBurstLimit: 5000, ThrottlingRateLimit: 50 },
          "GET /burst": {
            ThrottlingBurstLimit: 20,
            ThrottlingRateLimit: 10000,
          },
          "GET /both": { ThrottlingBurstLimit: 5000, ThrottlingRateLimit: 50 },
          "GET /metrics": {
            DetailedMetricsEnabled: true,
            ThrottlingBurstLimit: 5000,
          },
          "GET /removed": {
            ThrottlingBurstLimit: 5000,
            ThrottlingRateLimit: 1,
          },
        },
      }),
    });
    const stage = new Stage("stage", {
      config: { StageName: "$default" } as any,
      dependencies: {} as any,
    });
    const key = { ApiId: "api-1", StageName: "$default" };

    const read = (await stage.read!(key, undefined, {
      ...key,
      RouteSettings: {
        "GET /rate": { ThrottlingRateLimit: 50 },
        "GET /burst": { ThrottlingBurstLimit: 20 },
        "GET /both": { ThrottlingBurstLimit: 10, ThrottlingRateLimit: 50 },
        "GET /metrics": { DetailedMetricsEnabled: true },
      },
    })) as Record<string, unknown>;

    expect(read.RouteSettings).toEqual({
      "GET /rate": { ThrottlingRateLimit: 50 },
      "GET /burst": { ThrottlingBurstLimit: 20 },
      "GET /both": { ThrottlingBurstLimit: 5000, ThrottlingRateLimit: 50 },
      "GET /metrics": {
        DetailedMetricsEnabled: true,
        ThrottlingBurstLimit: 5000,
      },
      "GET /removed": { ThrottlingBurstLimit: 5000, ThrottlingRateLimit: 1 },
    });
  });

  it("reports no drift for a route's settings with one throttling limit", async () => {
    const api = new Api("api", { config: { ProtocolType: "HTTP" } });
    const RouteSettings = { $default: { ThrottlingRateLimit: 50 } };
    const stage = new Stage("stage", {
      config: { StageName: "$default", RouteSettings },
      dependencies: { api },
    });
    const apiParams = { ProtocolType: "HTTP", Name: "app" };
    const stageParams = {
      StageName: "$default",
      ApiId: "api-1",
      RouteSettings,
    };
    mockClient({
      getApi: () => ({ ApiId: "api-1", ...apiParams }),
      getStage: () => ({
        StageName: "$default",
        RouteSettings: {
          $default: { ThrottlingBurstLimit: 5000, ThrottlingRateLimit: 50 },
        },
      }),
    });
    const record = (
      id: string,
      type: string,
      params: Record<string, unknown>,
      output: Record<string, unknown>,
    ) => ({
      version: 1,
      id,
      type,
      provider: "test",
      config: params,
      params,
      output,
      lastOperation: "create",
      lastOperationAt: "2026-07-22T00:00:00.000Z",
    });

    const plan = await createPlan({
      ...awsSession,
      app: "app",
      stage: "test",
      resources: [api, stage],
      state: new MemoryStateBackend({
        "aws:api:api": record("aws:api:api", Api.type, apiParams, {
          ...apiParams,
          ApiId: "api-1",
        }),
        "aws:api-stage:stage": record(
          "aws:api-stage:stage",
          Stage.type,
          stageParams,
          stageParams,
        ),
      } as any),
    });

    expect(
      plan.nodes.find((node) => node.id === "aws:api-stage:stage"),
    ).toMatchObject({
      decision: "noop",
    });
  });
});

describe("API Gateway authorizer", () => {
  const auth = new RouteAuth("auth", {
    config: { Name: "jwt" } as any,
    dependencies: {} as any,
  });
  const params = { ApiId: "api-1", Name: "jwt" } as any;

  it("reports a create that failed before AWS answered as unknown", async () => {
    mockClient({
      createAuthorizer: () => {
        throw networkError("CreateAuthorizer");
      },
    });

    await expect(auth.create(params)).rejects.toSatisfy(
      ResourceCreationUnknownError.is,
    );
  });

  const declare = (config: object, jwt: object = {}) => {
    const JwtConfiguration = {
      Audience: ["app"],
      Issuer: "https://auth.example",
      ...jwt,
    };
    return () =>
      new RouteAuth("auth", {
        config: {
          Name: "jwt",
          AuthorizerType: "JWT",
          IdentitySource: ["$request.header.Authorization"],
          JwtConfiguration,
          ...config,
        } as any,
        dependencies: {} as any,
      });
  };

  it.each([
    ["a name with a slash", "Name", { Name: "a/b" }, {}],
    [
      "a REQUEST authorizer",
      "AuthorizerType",
      { AuthorizerType: "REQUEST" },
      {},
    ],
    [
      "two identity sources",
      "IdentitySource",
      { IdentitySource: ["$request.header.a", "$request.header.b"] },
      {},
    ],
    [
      "an identity source of a stage variable",
      "IdentitySource",
      { IdentitySource: ["$stageVariables.a"] },
      {},
    ],
    ["no audience", "JwtConfiguration", {}, { Audience: [] }],
    ["an empty audience", "JwtConfiguration", {}, { Audience: [""] }],
    ["an audience twice", "JwtConfiguration", {}, { Audience: ["a", "a"] }],
    [
      "51 audiences",
      "JwtConfiguration",
      {},
      { Audience: Array.from({ length: 51 }, (_, i) => `a${i}`) },
    ],
    ["no issuer", "JwtConfiguration", {}, { Issuer: undefined }],
    [
      "an issuer without https",
      "JwtConfiguration",
      {},
      { Issuer: "http://auth.example" },
    ],
  ])("refuses %s when it is declared", (_, field, config, jwt) => {
    expect(declare(config, jwt)).toThrow(`Invalid ${field}`);
  });

  it("accepts an authorizer at the limits", () => {
    expect(
      declare(
        {
          Name: "a.B_1-".padEnd(1024, "x"),
          IdentitySource: ["$request.querystring.token"],
        },
        { Audience: Array.from({ length: 50 }, (_, i) => `a${i}`) },
      ),
    ).not.toThrow();
  });

  it("retries an API edit that conflicted with another edit", async () => {
    const details = {
      code: "ConflictException",
      status: 409,
      message:
        "Unable to complete operation due to concurrent modification. Please try again later.",
    };
    const conflict = awsError(
      AwsInvalidInputError,
      "CreateAuthorizer",
      details,
      {
        kind: "invalid input",
        ...details,
      },
    );
    mockClient({
      createAuthorizer: () => {
        throw conflict;
      },
      deleteAuthorizer: () => {
        throw awsError(AwsError, "DeleteAuthorizer", details);
      },
    });

    await expect(auth.create(params)).rejects.toSatisfy(
      ResourceOperationPendingError.is,
    );
    await expect(
      auth.delete({ ApiId: "api-1", AuthorizerId: "a-1" }, {} as any),
    ).rejects.toSatisfy(ResourceOperationPendingError.is);
  });

  it("does not retry a different authorizer conflict", async () => {
    const error = awsError(AwsInvalidInputError, "CreateAuthorizer", {
      code: "ConflictException",
      status: 409,
      message: "Unable to complete operation due to concurrent modification.",
    });
    mockClient({
      createAuthorizer: () => {
        throw error;
      },
    });

    await expect(auth.create(params)).rejects.toBe(error);
  });

  it("finds the authorizer with the name in the API", async () => {
    const calls = mockClient({
      getAuthorizers: () => ({
        Items: [
          { AuthorizerId: "a-1", Name: "other" },
          { AuthorizerId: "a-2", Name: "jwt" },
        ],
      }),
    });

    await expect(auth.find!(params)).resolves.toEqual({ AuthorizerId: "a-2" });
    expect(calls[0]!.input).toEqual({ ApiId: "api-1", NextToken: undefined });
  });

  it("fails the authorizer search when a later page is missing", async () => {
    const error = notFound("GetAuthorizers");
    mockClient({
      getAuthorizers: ({ NextToken }) => {
        if (NextToken) throw error;
        return { Items: [], NextToken: "more" };
      },
    });

    await expect(auth.find!(params)).rejects.toBe(error);
  });

  it("reports no authorizer when the API does not exist", async () => {
    const error = notFound("GetAuthorizers");
    mockClient({
      getAuthorizers: () => {
        throw error;
      },
    });

    const found = auth.find!(params);
    await expect(found).rejects.toSatisfy(ResourceNotFoundError.is);
    await expect(found).rejects.toMatchObject({ cause: error });
  });

  it("reports no authorizer when none has the name", async () => {
    mockClient({
      getAuthorizers: () => ({ Items: [{ AuthorizerId: "a-1", Name: "x" }] }),
    });

    await expect(auth.find!(params)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });

  it("fails to find the authorizer when several have the name, and names them", async () => {
    mockClient({
      getAuthorizers: () => ({
        Items: [
          { AuthorizerId: "a-1", Name: "jwt" },
          { AuthorizerId: "a-2", Name: "jwt" },
        ],
      }),
    });

    const found = auth.find!(params);

    await expect(found).rejects.toThrow("a-1, a-2");
    await expect(found).rejects.not.toSatisfy(ResourceNotFoundError.is);
  });

  it("deletes an authorizer that is gone without an error", async () => {
    mockClient({
      deleteAuthorizer: () => {
        throw notFound("DeleteAuthorizer");
      },
    });

    await expect(
      auth.delete({ ApiId: "api-1", AuthorizerId: "a-1" }, {} as any),
    ).resolves.toBeUndefined();
  });
});

describe("API Gateway route", () => {
  const route = new Route("route", {
    config: { RouteKey: "GET /todos" } as any,
    dependencies: {} as any,
  });
  const key = { ApiId: "api-1", RouteId: "r-1" };
  const params = {
    ApiId: "api-1",
    RouteKey: "GET /todos",
    AuthorizationType: "NONE",
    Target: "integrations/i-1",
  } as const;

  it("reports a route key that the API already has as already existing", async () => {
    const conflict = awsError(
      AwsAlreadyExistsError,
      "CreateRoute",
      {
        code: "ConflictException",
        message: "Route with key GET /todos already exists for this API",
        status: 409,
      },
      { kind: "already exists", code: "ConflictException" },
    );
    mockClient({
      createRoute: () => {
        throw conflict;
      },
    });

    const created = route.create(params);

    await expect(created).rejects.toSatisfy(ResourceAlreadyExistsError.is);
    await expect(created).rejects.toMatchObject({ cause: conflict });
  });

  it("finds the route with the route key", async () => {
    const calls = mockClient({
      getRoutes: () => ({
        Items: [
          { RouteId: "r-1", RouteKey: "POST /todos" },
          { RouteId: "r-2", RouteKey: "GET /todos" },
        ],
      }),
    });

    await expect(
      route.find!({ ApiId: "api-1", RouteKey: "GET /todos" }),
    ).resolves.toEqual({ RouteId: "r-2" });
    expect(calls[0]!.input).toEqual({ ApiId: "api-1", NextToken: undefined });
  });

  it("reports no route when none has the route key", async () => {
    mockClient({
      getRoutes: () => ({ Items: [{ RouteId: "r-1", RouteKey: "POST /x" }] }),
    });

    await expect(
      route.find!({ ApiId: "api-1", RouteKey: "GET /todos" }),
    ).rejects.toSatisfy(ResourceNotFoundError.is);
  });

  it("fails the route search when a later page is missing", async () => {
    const error = notFound("GetRoutes");
    mockClient({
      getRoutes: ({ NextToken }) => {
        if (NextToken) throw error;
        return { Items: [], NextToken: "more" };
      },
    });

    await expect(
      route.find!({ ApiId: "api-1", RouteKey: "GET /todos" }),
    ).rejects.toBe(error);
  });

  it("reports no route when the API does not exist", async () => {
    const error = notFound("GetRoutes");
    mockClient({
      getRoutes: () => {
        throw error;
      },
    });

    const found = route.find!({ ApiId: "api-1", RouteKey: "GET /todos" });

    await expect(found).rejects.toSatisfy(ResourceNotFoundError.is);
    await expect(found).rejects.toMatchObject({ cause: error });
  });

  it("finds and reads a route whose method config gives in lower case", async () => {
    // API Gateway stores the method in capitals.
    mockClient({
      getRoutes: () => ({
        Items: [{ RouteId: "r-1", RouteKey: "GET /Todos" }],
      }),
      getRoute: () => ({ RouteId: "r-1", RouteKey: "GET /Todos" }),
    });
    const lower = { ...params, RouteKey: "get /Todos" };

    await expect(route.find!(lower)).resolves.toEqual({ RouteId: "r-1" });
    await expect(route.read!(key, undefined, lower)).resolves.toMatchObject({
      RouteKey: "get /Todos",
    });
    // The path is case-sensitive.
    await expect(
      route.read!(key, undefined, { ...params, RouteKey: "get /todos" }),
    ).resolves.toMatchObject({ RouteKey: "GET /Todos" });
  });

  const declare = (config: object) => () =>
    new Route("route", {
      config: { RouteKey: "GET /todos", ...config } as any,
      dependencies: {} as any,
    });

  it.each([
    "/todos",
    "GET todos",
    "$connect",
    "GET /todos/",
    "GET //todos",
    "GET /to dos",
    "GET /todos?done=1",
    "GET /{id}/items/{id}",
    "GET /{id}/items/{id+}",
    "GET /{proxy+}/items",
    "GET /items-{id}",
  ])("refuses the route key %s when it is declared", (RouteKey) => {
    expect(declare({ RouteKey })).toThrow("Invalid RouteKey");
  });

  it.each([
    "$default",
    "GET /",
    "any /todos",
    "GET /v1.0/a:b_c-d/{todo.id}/{proxy+}",
  ])("accepts the route key %s", (RouteKey) => {
    expect(declare({ RouteKey })).not.toThrow();
  });

  it.each([
    ["11 scopes", Array.from({ length: 11 }, (_, i) => `s${i}`)],
    ["a scope twice", ["a", "a"]],
    ["an empty scope", [""]],
  ])("refuses %s when it is declared", (_, AuthorizationScopes) => {
    expect(declare({ AuthorizationScopes })).toThrow(
      "Invalid AuthorizationScopes",
    );
  });

  it("accepts 10 scopes", () => {
    const scopes = ["orders:Read", "https://a.example/b", "c.d"];
    const more = Array.from({ length: 7 }, (_, i) => `s${i}`);
    expect(
      declare({ AuthorizationScopes: [...scopes, ...more] }),
    ).not.toThrow();
  });

  it("removes the authorization and the API key requirement that config no longer sets", async () => {
    const calls = mockClient();
    const { AuthorizationType: _, ...withoutAuthorization } = params;

    await route.update!(
      key,
      { AuthorizationType: undefined, ApiKeyRequired: undefined } as any,
      withoutAuthorization,
      {} as any,
    );

    expect(calls[0]!.input).toMatchObject({
      ApiKeyRequired: false,
      AuthorizationScopes: [],
      AuthorizationType: "NONE",
    });
  });

  it("removes the scopes, the target and the request parameters that config no longer sets", async () => {
    const calls = mockClient({
      getRoute: () => ({
        RequestParameters: { "route.request.header.a": { Required: true } },
      }),
    });
    const { Target: _, ...withoutTarget } = params;

    await route.update!(
      key,
      {
        AuthorizationScopes: undefined,
        Target: undefined,
        RequestParameters: undefined,
      } as any,
      withoutTarget,
      {} as any,
    );

    expect(calls).toEqual([
      { method: "getRoute", input: key },
      {
        method: "deleteRouteRequestParameter",
        input: { ...key, RequestParameterKey: "route.request.header.a" },
      },
      {
        method: "updateRoute",
        input: expect.objectContaining({
          ...key,
          AuthorizationScopes: [],
          AuthorizationType: "NONE",
          Target: "",
        }),
      },
    ]);
  });

  it("leaves out the fields that config never set from an update", async () => {
    const calls = mockClient();

    await route.update!(key, { RouteKey: "GET /x" } as any, params, {} as any);

    expect(calls[0]!.input).not.toHaveProperty("OperationName", "");
    expect(calls[0]!.input.OperationName).toBeUndefined();
  });

  it("removes the scopes from a route that no longer uses a JWT", async () => {
    const calls = mockClient();
    const open = { ...params, AuthorizationType: "NONE" as const };
    const patch = { AuthorizationType: "NONE" } as any;
    await route.update!(key, patch, open, {} as any);
    expect(calls[0]!.input.AuthorizationScopes).toEqual([]);
  });

  it("keeps the scopes that someone else has added", async () => {
    const calls = mockClient();
    const jwt = { ...params, AuthorizationType: "JWT" as const };

    await route.update!(key, { OperationName: "a" } as any, jwt, {} as any);

    expect(calls[0]!.input.AuthorizationScopes).toBeUndefined();
  });
});

describe("API Gateway stage", () => {
  it.each([
    ["$default", false, ["https://example.org"]],
    ["dev", false, ["https://example.org/dev"]],
    ["dev", true, []],
  ] as const)(
    "saves the address for %s with DisableExecuteApiEndpoint=%s",
    (StageName, DisableExecuteApiEndpoint, expected) => {
      const api = new Api("api", { config: { ProtocolType: "HTTP" } });
      api.setOutput({
        ApiEndpoint: "https://example.org",
        DisableExecuteApiEndpoint,
      } as typeof api.output);
      const stage = new Stage("stage", {
        config: { StageName },
        dependencies: { api },
      });
      const params = { StageName, ApiId: "api-1" };
      expect(stage.publicUrls!({ params, output: params })).toEqual(expected);
    },
  );

  const stage = new Stage("stage", {
    config: { StageName: "$default" } as any,
    dependencies: {} as any,
  });
  const key = { ApiId: "api-1", StageName: "$default" };

  const declare = (config: object) => () =>
    new Stage("stage", {
      config: { StageName: "$default", ...config } as any,
      dependencies: {} as any,
    });
  const DestinationArn = "arn:aws:logs:eu-west-2:123456789012:log-group:api";
  const Format = "$context.requestId";
  const variables = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`v${i}`, "x"]));

  it.each([
    ["an empty name", "StageName", { StageName: "" }],
    ["a name with a dot", "StageName", { StageName: "v1.0" }],
    ["a name with another $", "StageName", { StageName: "$other" }],
    ["a name of 129", "StageName", { StageName: "s".repeat(129) }],
    [
      "a log group's name",
      "AccessLogSettings",
      { AccessLogSettings: { DestinationArn: "api", Format } },
    ],
    [
      "a log format without a request ID",
      "AccessLogSettings",
      { AccessLogSettings: { DestinationArn, Format: "$context.status" } },
    ],
    [
      "a log format of 3001 characters",
      "AccessLogSettings",
      { AccessLogSettings: { DestinationArn, Format: Format.padEnd(3001) } },
    ],
    [
      "a negative default limit",
      "DefaultRouteSettings",
      { DefaultRouteSettings: { ThrottlingRateLimit: -1 } },
    ],
    [
      "a fraction as a route's burst limit",
      "RouteSettings",
      { RouteSettings: { "GET /a": { ThrottlingBurstLimit: 1.5 } } },
    ],
    [
      "a variable name with a hyphen",
      "StageVariables",
      { StageVariables: { "a-b": "x" } },
    ],
    ["an empty variable", "StageVariables", { StageVariables: { a: "" } }],
    ["a variable with a $", "StageVariables", { StageVariables: { a: "$b" } }],
    [
      "a variable of 513 characters",
      "StageVariables",
      { StageVariables: { a: "x".repeat(513) } },
    ],
    ["101 variables", "StageVariables", { StageVariables: variables(101) }],
    ["a tag key that starts with aws:", "Tags", { Tags: { "aws:x": "" } }],
  ])("refuses %s when it is declared", (_, field, config) => {
    expect(declare(config)).toThrow(`Invalid ${field}`);
  });

  it.each([
    ["a name of 128 characters", { StageName: "Dev_1-".padEnd(128, "x") }],
    [
      "a log format of 3000 characters",
      {
        AccessLogSettings: {
          DestinationArn,
          Format: "$context.extendedRequestId".padEnd(3000),
        },
      },
    ],
    [
      "limits of 0 and a fraction as the rate limit",
      {
        DefaultRouteSettings: {
          ThrottlingBurstLimit: 0,
          ThrottlingRateLimit: 1.5,
        },
      },
    ],
    [
      "every character that a variable can have",
      { StageVariables: { a_1: "aZ9 -._~:/?#&=,*@" } },
    ],
    ["100 variables", { StageVariables: variables(100) }],
  ])("accepts %s", (_, config) => {
    expect(declare(config)).not.toThrow();
  });

  it("reads the ARN of the log group as config gives it, with or without :*", async () => {
    // API Gateway stores the ARN without the `:*`.
    mockClient({
      getStage: () => ({ AccessLogSettings: { DestinationArn, Format } }),
    });
    const read = async (configured: string) => {
      const result = await stage.read!(key, undefined, {
        ...key,
        AccessLogSettings: { DestinationArn: configured, Format },
      });
      return (result as any).AccessLogSettings.DestinationArn;
    };

    await expect(read(`${DestinationArn}:*`)).resolves.toBe(
      `${DestinationArn}:*`,
    );
    await expect(read(DestinationArn)).resolves.toBe(DestinationArn);
    await expect(read(`${DestinationArn}-2:*`)).resolves.toBe(DestinationArn);
  });

  it("turns off automatic deployment that config no longer sets", async () => {
    const calls = mockClient();

    await stage.update!(key, { AutoDeploy: undefined } as any, key, {} as any);

    expect(calls[0]!.input).toMatchObject({ ...key, AutoDeploy: false });
  });

  it("reports a stage name that the API already has as already existing", async () => {
    const conflict = awsError(
      AwsAlreadyExistsError,
      "CreateStage",
      {
        code: "ConflictException",
        message: "Stage already exists",
        status: 409,
      },
      { kind: "already exists", code: "ConflictException" },
    );
    mockClient({
      createStage: () => {
        throw conflict;
      },
    });

    const created = stage.create(key);

    await expect(created).rejects.toSatisfy(ResourceAlreadyExistsError.is);
    await expect(created).rejects.toMatchObject({ cause: conflict });
  });

  it("removes the access log settings, route settings and stage variables that config no longer sets", async () => {
    const calls = mockClient({
      getStage: () => ({
        AccessLogSettings: { DestinationArn: "arn:log", Format: "$context" },
        RouteSettings: {
          "GET /a": { ThrottlingBurstLimit: 1 },
          "GET /b": { ThrottlingBurstLimit: 1, ThrottlingRateLimit: 1 },
        },
        StageVariables: { a: "1", b: "2" },
      }),
    });
    const params = {
      ...key,
      RouteSettings: { "GET /b": { ThrottlingBurstLimit: 2 } },
      StageVariables: { a: "1" },
    };

    await stage.update!(
      key,
      {
        AccessLogSettings: undefined,
        RouteSettings: params.RouteSettings,
        StageVariables: params.StageVariables,
      } as any,
      params,
      {} as any,
    );

    expect(calls).toEqual([
      { method: "getStage", input: key },
      { method: "deleteAccessLogSettings", input: key },
      { method: "deleteRouteSettings", input: { ...key, RouteKey: "GET /a" } },
      { method: "deleteRouteSettings", input: { ...key, RouteKey: "GET /b" } },
      {
        method: "updateStage",
        input: expect.objectContaining({
          ...key,
          RouteSettings: params.RouteSettings,
          StageVariables: { a: "1", b: "" },
        }),
      },
    ]);
  });

  it("waits when API Gateway takes the removal of a stage variable for an empty value", async () => {
    const refusal = (value: string) =>
      awsError(AwsInvalidInputError, "UpdateStage", {
        code: "BadRequestException",
        message: `Invalid stage variable value: ${value}.  Please use values with alphanumeric characters`,
      });
    const params = { ...key, StageVariables: { a: "1" } };
    const update = (context = {}) =>
      stage.update!(
        key,
        { StageVariables: params.StageVariables } as any,
        params,
        context as any,
      );
    let error: Error | undefined = refusal("");
    const calls = mockClient({
      getStage: () => ({ StageVariables: { a: "1", b: "2" } }),
      updateStage: () => {
        if (error) throw error;
        return {};
      },
    });

    const pending = await update().catch((caught: unknown) => caught);
    expect(pending).toSatisfy(ResourceOperationPendingError.is);
    expect(pending).toMatchObject({ cause: error });

    error = undefined;
    await update((pending as ResourceOperationPendingError).callbackContext);
    expect(calls.at(-1)).toMatchObject({
      method: "updateStage",
      input: { StageVariables: { a: "1", b: "" } },
    });

    // A value that config gives is refused for good.
    error = refusal("$1");
    const refused = await update().catch((caught: unknown) => caught);
    expect(refused).toBeInstanceOf(Error);
    expect(refused).not.toSatisfy(ResourceOperationPendingError.is);
  });

  it("removes the client certificate and resets the default route settings that config no longer sets", async () => {
    const calls = mockClient({
      getStage: () => ({
        ClientCertificateId: "cert-1",
        DefaultRouteSettings: {
          DataTraceEnabled: true,
          DetailedMetricsEnabled: true,
          LoggingLevel: "INFO",
          ThrottlingBurstLimit: 10,
        },
      }),
    });
    const DefaultRouteSettings = { ThrottlingBurstLimit: 10 };

    await stage.update!(
      key,
      { ClientCertificateId: undefined, DefaultRouteSettings } as any,
      { ...key, DefaultRouteSettings },
      {} as any,
    );

    expect(calls).toEqual([
      { method: "getStage", input: key },
      {
        method: "updateStage",
        input: expect.objectContaining({
          ...key,
          ClientCertificateId: "",
          DefaultRouteSettings: {
            DataTraceEnabled: false,
            DetailedMetricsEnabled: false,
            LoggingLevel: "OFF",
            ThrottlingBurstLimit: 10,
          },
        }),
      },
    ]);
  });

  it("sends no reset for a default route setting that already has the value of a new stage", async () => {
    // A stage of an HTTP API, which has no DataTraceEnabled or LoggingLevel.
    const calls = mockClient({
      getStage: () => ({
        DefaultRouteSettings: { DetailedMetricsEnabled: false },
      }),
    });

    await stage.update!(
      key,
      { DefaultRouteSettings: undefined } as any,
      key,
      {} as any,
    );

    expect(calls[1]).toEqual({
      method: "updateStage",
      input: expect.objectContaining({ DefaultRouteSettings: undefined }),
    });
  });

  it("changes the tags with the stage's ARN, without an update of the stage", async () => {
    vi.stubEnv("AWS_REGION", "eu-north-1");
    const calls = mockClient({
      getStage: () => ({ Tags: { a: "1", b: "2" } }),
    });
    const Tags = { a: "3" };

    await stage.update!(key, { Tags } as any, { ...key, Tags }, {} as any);

    const ResourceArn =
      "arn:aws:apigateway:eu-north-1::/apis/api-1/stages/$default";
    expect(calls).toEqual([
      { method: "getStage", input: key },
      { method: "untagResource", input: { ResourceArn, TagKeys: ["b"] } },
      { method: "tagResource", input: { ResourceArn, Tags } },
    ]);
  });

  it("refuses to remove a description or a throttling limit, which API Gateway can't remove", () => {
    const rejectChange = Stage.rejectChange!;
    const previous = {
      ...key,
      Description: "old",
      DefaultRouteSettings: { ThrottlingRateLimit: 5 },
    };

    expect(
      rejectChange(
        previous,
        { ...key, DefaultRouteSettings: { ThrottlingRateLimit: 5 } },
        { replace: false },
      ),
    ).toBe(
      'API Gateway can\'t remove the description of the stage $default. Set Description back to "old", or to another description.',
    );
    expect(
      rejectChange(
        previous,
        { ...key, Description: "old" },
        { replace: false },
      ),
    ).toBe(
      "API Gateway can't remove ThrottlingRateLimit from the DefaultRouteSettings of the stage $default. Set ThrottlingRateLimit back to 5, or to another limit. A limit of 0 throttles every request.",
    );
    expect(
      rejectChange(
        previous,
        {
          ...key,
          Description: "new",
          DefaultRouteSettings: { ThrottlingRateLimit: 1 },
        },
        { replace: false },
      ),
    ).toBeUndefined();
    expect(rejectChange(previous, key, { replace: true })).toBeUndefined();
    expect(
      rejectChange(previous, undefined, { replace: false }),
    ).toBeUndefined();
  });

  it("updates the stage without reading it when no map or settings changed", async () => {
    const calls = mockClient();

    await stage.update!(
      key,
      { AutoDeploy: true } as any,
      { ...key, AutoDeploy: true },
      {} as any,
    );

    expect(calls.map(({ method }) => method)).toEqual(["updateStage"]);
  });
});

describe("API Gateway Lambda integration", () => {
  const integration = new LambdaIntegration("integration", {
    config: {} as any,
    dependencies: {} as any,
  });
  const key = { ApiId: "api-1", IntegrationId: "i-1" };
  const params = {
    ApiId: "api-1",
    IntegrationType: "AWS_PROXY",
    IntegrationUri: "arn:aws:apigateway:eu-west-2:lambda:path/fn",
    PayloadFormatVersion: "2.0",
  } as const;

  it("reports a create that failed before AWS answered as unknown", async () => {
    mockClient({
      createIntegration: () => {
        throw networkError("CreateIntegration");
      },
    });

    await expect(integration.create(params)).rejects.toSatisfy(
      ResourceCreationUnknownError.is,
    );
  });

  it("rejects a payload format version that API Gateway does not have", () => {
    expect(
      () =>
        new LambdaIntegration("bad-integration", {
          config: { PayloadFormatVersion: "3.0" } as any,
          dependencies: {} as any,
        }),
    ).toThrow(ValueValidationError);
  });

  const declare = (config: object) => () =>
    new LambdaIntegration("integration", {
      config: config as any,
      dependencies: {} as any,
    });

  it.each([
    ["a timeout of 49 ms", "TimeoutInMillis", { TimeoutInMillis: 49 }],
    ["a timeout of 30001 ms", "TimeoutInMillis", { TimeoutInMillis: 30001 }],
    [
      "credentials of a user",
      "CredentialsArn",
      { CredentialsArn: "arn:aws:iam::*:user/*" },
    ],
    [
      "an empty request parameter",
      "RequestParameters",
      { RequestParameters: { "append:header.a": "" } },
    ],
    [
      "response parameters of the status 600",
      "ResponseParameters",
      { ResponseParameters: { 600: { "overwrite:statuscode": "200" } } },
    ],
    [
      "a response parameter that changes the query string",
      "ResponseParameters",
      { ResponseParameters: { 200: { "overwrite:querystring.a": "x" } } },
    ],
    [
      "an empty response parameter",
      "ResponseParameters",
      { ResponseParameters: { 200: { "remove:header.a": "" } } },
    ],
    [
      "a status without response parameters",
      "ResponseParameters",
      { ResponseParameters: { 200: {} } },
    ],
  ])("refuses %s when it is declared", (_, field, config) => {
    expect(declare(config)).toThrow(`Invalid ${field}`);
  });

  it.each([
    ["the shortest timeout", { TimeoutInMillis: 50 }],
    ["the longest timeout", { TimeoutInMillis: 30000 }],
    [
      "a role with a path",
      { CredentialsArn: "arn:aws-cn:iam::123456789012:role/a/b" },
    ],
    [
      "response parameters in any letter case",
      {
        ResponseParameters: {
          200: { "Overwrite:Header.a": "x", "remove:header.b": "''" },
          599: { "overwrite:StatusCode": "503" },
        },
      },
    ],
  ])("accepts %s", (_, config) => {
    expect(declare(config)).not.toThrow();
  });

  it("sets a timeout that config no longer sets back to that of a new integration", async () => {
    const calls = mockClient();

    await integration.update!(
      key,
      { TimeoutInMillis: undefined } as any,
      params,
      {} as any,
    );

    expect(calls[0]!.input).toMatchObject({ ...key, TimeoutInMillis: 30000 });
  });

  it("removes the description and the request parameters that config no longer sets", async () => {
    const calls = mockClient({
      getIntegration: () => ({
        RequestParameters: { "append:header.a": "x", "append:header.b": "y" },
      }),
    });
    const RequestParameters = { "append:header.a": "x" };

    await integration.update!(
      key,
      { Description: undefined, RequestParameters } as any,
      { ...params, RequestParameters },
      {} as any,
    );

    expect(calls).toEqual([
      { method: "getIntegration", input: key },
      {
        method: "updateIntegration",
        input: expect.objectContaining({
          ...key,
          Description: "",
          IntegrationType: "AWS_PROXY",
          RequestParameters: { "append:header.a": "x", "append:header.b": "" },
        }),
      },
    ]);
  });

  it("removes the response parameters that config no longer sets", async () => {
    const calls = mockClient({
      getIntegration: () => ({
        ResponseParameters: {
          "200": { "overwrite:statuscode": "204", "append:header.a": "x" },
          "500": { "overwrite:statuscode": "503" },
        },
      }),
    });
    const ResponseParameters = { "200": { "overwrite:statuscode": "204" } };

    await integration.update!(
      key,
      { ResponseParameters } as any,
      { ...params, ResponseParameters },
      {} as any,
    );

    expect(calls[1]).toEqual({
      method: "updateIntegration",
      input: expect.objectContaining({
        ResponseParameters: {
          "200": { "overwrite:statuscode": "204", "append:header.a": "" },
          "500": {},
        },
      }),
    });
  });

  it("fails the delete of an integration that a route uses", async () => {
    const error = awsError(
      AwsError,
      "DeleteIntegration",
      {
        code: "ConflictException",
        message:
          "Cannot delete Integration because it is referenced by the following Routes with Ids: [r-1]",
        status: 409,
      },
      { kind: "refused", code: "ConflictException" },
    );
    mockClient({
      deleteIntegration: () => {
        throw error;
      },
    });

    await expect(integration.delete(key, {} as any)).rejects.toBe(error);
  });
});
