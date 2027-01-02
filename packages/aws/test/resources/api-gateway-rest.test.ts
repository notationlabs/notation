import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AwsError,
  AwsNetworkError,
} from "@notation/blueprints-aws-api-gateway";
import {
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type BaseResource,
  type ResourceOperationContext,
} from "@notation/resource";
import { sources } from "@notation/std/resources";
import * as rest from "src/resources/api-gateway-rest";
import { apiGatewayClient } from "src/resources/api-gateway-rest/client";
import { refuseCalls } from "./refuse-calls";

const client = () => apiGatewayClient() as any;

function answer(method: string, run: (input: any) => unknown = () => {}) {
  return vi
    .spyOn(client(), method)
    .mockImplementation(async (input) => run(input) ?? {});
}

type Kind = "not found" | "refused" | "retry" | "invalid input";
const fail =
  (code: string, status: number, kind?: Kind, message = `AWS says ${code}`) =>
  (): never => {
    throw new AwsError({
      service: "api-gateway",
      call: "AnyCall",
      message,
      code,
      status,
      matched: kind && { kind, code, status },
    });
  };
const missing = fail("NotFoundException", 404, "not found");
const conflict = fail("ConflictException", 409, "refused");
const invalid = fail("BadRequestException", 400, "invalid input");
const concurrent = fail(
  "ConflictException",
  409,
  "refused",
  "Unable to complete operation due to concurrent modification. Please try again later.",
);
const lost = (): never => {
  throw new AwsNetworkError({
    service: "api-gateway",
    call: "AnyCall",
    message: "socket hang up",
  });
};

beforeEach(() => {
  vi.stubEnv("AWS_REGION", "us-west-2");
  refuseCalls(client());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

type Class = { new (id: string, options: any): any };
/** A resource of the class, for calls with params of the test. */
const of = (type: Class, config: object = {}): BaseResource =>
  new type("it", { config });

const read = (type: Class, key: object, params: object = {}) =>
  of(type).read!(key, undefined, params as never) as Promise<any>;
const create = (
  type: Class,
  params: object,
  context?: ResourceOperationContext,
) => of(type).create(params as never, context) as Promise<any>;
const remove = (type: Class, key: object) =>
  of(type).delete!(key as never, undefined as never);

/** Runs an update of the params in `patch`, and returns the operations. */
async function update(
  type: Class,
  key: object,
  method: string,
  patch: object,
  params: object = patch,
  state: object = {},
): Promise<any[]> {
  const call = answer(method);
  await of(type).update!(key, patch, params as never, state, undefined);
  return call.mock.calls.flatMap(([input]) => (input as any).patchOperations);
}
const reject = (
  type: Class,
  previous: object,
  desired: object | undefined,
): string | undefined =>
  (of(type).rejectChange as any)?.(previous, desired, { replace: false });

// Async, because a class can also refuse the config when it is declared.
const declare = async (type: Class, config: object) =>
  of(type, config).planParams();
const secret = (id = "secret") =>
  new sources.Env(id, { config: { key: "ANY", version: "1" } }).credentials
    .value;

const API = { RestApiId: "api1" };
const METHOD = { ...API, ResourceId: "r1", HttpMethod: "GET" };
const STAGE = { ...API, StageName: "prod" };

describe("every resource", () => {
  const classes = Object.values(rest).filter(
    (value): value is any => typeof value === "function" && "type" in value,
  );

  it("is untested, and never replaced", () => {
    expect(classes).toHaveLength(17);
    for (const Resource of classes) {
      const { type, untested } = of(Resource);
      expect([type, untested]).toEqual([type, true]);
      expect(type).toMatch(/^aws\/apiGatewayRest\/APIGateway/);
    }
    expect(rest.APIGatewayStage.blocksDeleteOf).toEqual([
      rest.APIGatewayDeployment.type,
    ]);
  });

  const named: [Class, object, get: string, put: string][] = [
    [rest.APIGatewayResourceMethod, METHOD, "getMethod", "putMethod"],
    [
      rest.APIGatewayMethodResponse,
      { ...METHOD, StatusCode: "200" },
      "getMethodResponse",
      "putMethodResponse",
    ],
    [rest.APIGatewayIntegration, METHOD, "getIntegration", "putIntegration"],
    [
      rest.APIGatewayIntegrationResponse,
      { ...METHOD, StatusCode: "200" },
      "getIntegrationResponse",
      "putIntegrationResponse",
    ],
    [rest.APIGatewayStage, STAGE, "getStage", "createStage"],
    [
      rest.APIGatewayModel,
      { ...API, ModelName: "Order" },
      "getModel",
      "createModel",
    ],
    [
      rest.APIGatewayGatewayResponse,
      { ...API, ResponseType: "THROTTLED" },
      "getGatewayResponse",
      "putGatewayResponse",
    ],
    [
      rest.APIGatewayDomainName,
      { DomainName: "api.example.com" },
      "getDomainName",
      "createDomainName",
    ],
    [
      rest.APIGatewayBasePathMapping,
      { DomainName: "api.example.com", BasePath: "(none)" },
      "getBasePathMapping",
      "createBasePathMapping",
    ],
  ];

  it.each(named)(
    "doesn't take over one that exists: %o",
    async (type, key, get, put) => {
      const call = answer(put);
      answer(get, () => ({ description: "someone else's" }));
      await expect(create(type, key)).rejects.toThrow(
        "Refusing to take over an existing",
      );
      expect(call).not.toHaveBeenCalled();
      expect(of(type).requireCreateResult).toBe(true);

      // A read that fails says nothing about whether there is one.
      answer(get, fail("InternalFailure", 500));
      await expect(create(type, key)).rejects.toThrow();
      expect(call).not.toHaveBeenCalled();

      answer(get, missing);
      await create(type, key);
      expect(call).toHaveBeenCalledOnce();

      // A conflict with one that someone made in between is an error.
      answer(put, conflict);
      await expect(create(type, key)).rejects.toThrow("ConflictException");
    },
  );

  const deletes: [Class, object, call: string][] = [
    [rest.APIGatewayRestApi, API, "deleteRestApi"],
    [rest.APIGatewayResource, { ...API, ResourceId: "r" }, "deleteResource"],
    [rest.APIGatewayResourceMethod, METHOD, "deleteMethod"],
    [
      rest.APIGatewayMethodResponse,
      { ...METHOD, StatusCode: "200" },
      "deleteMethodResponse",
    ],
    [rest.APIGatewayIntegration, METHOD, "deleteIntegration"],
    [
      rest.APIGatewayIntegrationResponse,
      { ...METHOD, StatusCode: "200" },
      "deleteIntegrationResponse",
    ],
    [
      rest.APIGatewayDeployment,
      { ...API, DeploymentId: "d1" },
      "deleteDeployment",
    ],
    [rest.APIGatewayStage, STAGE, "deleteStage"],
    [rest.APIGatewayModel, { ...API, ModelName: "Order" }, "deleteModel"],
    [
      rest.APIGatewayRequestValidator,
      { ...API, RequestValidatorId: "v1" },
      "deleteRequestValidator",
    ],
    [
      rest.APIGatewayAuthorizer,
      { ...API, AuthorizerId: "a1" },
      "deleteAuthorizer",
    ],
    [rest.APIGatewayUsagePlan, { UsagePlanId: "p1" }, "deleteUsagePlan"],
    [rest.APIGatewayApiKey, { ApiKeyId: "k1" }, "deleteApiKey"],
    [
      rest.APIGatewayDomainName,
      { DomainName: "api.example.com" },
      "deleteDomainName",
    ],
    [
      rest.APIGatewayBasePathMapping,
      { DomainName: "api.example.com", BasePath: "(none)" },
      "deleteBasePathMapping",
    ],
  ];

  it.each(deletes)("deletes one that may be gone: %o", async (type, key, c) => {
    answer("getUsagePlan");
    const call = answer(c, missing);
    await remove(type, key);
    expect(call).toHaveBeenCalledOnce();
    answer(c, conflict);
    await expect(remove(type, key)).rejects.toThrow("ConflictException");
  });

  it("waits while another change of the same API runs", async () => {
    answer("deleteMethod", concurrent);
    await expect(
      remove(rest.APIGatewayResourceMethod, METHOD),
    ).rejects.toBeInstanceOf(ResourceOperationPendingError);
  });

  it("makes the changes of one API one after the other", async () => {
    let running = 0;
    let most = 0;
    vi.spyOn(client(), "deleteMethod").mockImplementation(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
    });
    const all = (restApiId: string) =>
      ["GET", "PUT", "POST"].map((HttpMethod) =>
        remove(rest.APIGatewayResourceMethod, {
          ...METHOD,
          RestApiId: restApiId,
          HttpMethod,
        }),
      );
    await Promise.all(all("api1"));
    expect(most).toBe(1);
    await Promise.all([...all("api2"), ...all("api3")]);
    expect(most).toBe(2);
  });
});

describe("APIGatewayRestApi", () => {
  const live = (settings: object = {}) =>
    answer("getRestApi", () => ({
      id: "api1",
      name: "shop",
      rootResourceId: "root",
      ...settings,
    }));

  it("needs an ID, and a list of operations for each change", async () => {
    answer("createRestApi");
    await expect(
      create(rest.APIGatewayRestApi, { RestApiName: "shop" }),
    ).rejects.toThrow("AWS returned no ID for the new APIGatewayRestApi");

    live({
      description: "old",
      binaryMediaTypes: ["image/png", "image/gif"],
      minimumCompressionSize: 1000,
      endpointConfiguration: { types: ["REGIONAL"], ipAddressType: "ipv4" },
    });
    const wanted = {
      RestApiName: "store",
      Description: undefined,
      BinaryMediaTypes: ["image/png", "image/webp"],
      MinimumCompressionSize: undefined,
      DisableExecuteApiEndpoint: true,
      EndpointConfiguration: {
        types: ["REGIONAL"],
        ipAddressType: "dualstack",
      },
    };
    expect(
      await update(rest.APIGatewayRestApi, API, "updateRestApi", wanted),
    ).toEqual([
      { op: "replace", path: "/name", value: "store" },
      { op: "remove", path: "/description" },
      { op: "replace", path: "/disableExecuteApiEndpoint", value: "true" },
      { op: "add", path: "/binaryMediaTypes/image~1webp" },
      { op: "remove", path: "/binaryMediaTypes/image~1gif" },
      { op: "replace", path: "/minimumCompressionSize", value: undefined },
      {
        op: "replace",
        path: "/endpointConfiguration/ipAddressType",
        value: "dualstack",
      },
    ]);
  });

  it("waits while AWS changes the API, and stops when that fails", async () => {
    live({ apiStatus: "UPDATING" });
    await expect(read(rest.APIGatewayRestApi, API)).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
    live({ apiStatus: "FAILED" });
    await expect(read(rest.APIGatewayRestApi, API)).rejects.toThrow("FAILED");
    answer("getRestApi", missing);
    await expect(read(rest.APIGatewayRestApi, API)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("knows a policy that AWS wrote in another form", async () => {
    const policy = (Resource: unknown, Effect = "Allow") =>
      JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          { Effect, Principal: "*", Action: "execute-api:Invoke", Resource },
        ],
      });
    const Policy = policy(["execute-api:/*"]);
    const arn = "arn:aws:execute-api:us-west-2:123456789012:api1/*";
    const stored = (text: string) => JSON.stringify(text).slice(1, -1);

    live({ policy: stored(policy(arn)) });
    expect((await read(rest.APIGatewayRestApi, API, { Policy })).Policy).toBe(
      Policy,
    );
    // Without a change, the update doesn't send it either.
    expect(
      await update(rest.APIGatewayRestApi, API, "updateRestApi", { Policy }),
    ).toEqual([]);

    live({ policy: stored(policy(arn, "Deny")) });
    expect(
      (await read(rest.APIGatewayRestApi, API, { Policy })).Policy,
    ).not.toBe(Policy);
    live();
    expect((await read(rest.APIGatewayRestApi, API, { Policy })).Policy).toBe(
      "",
    );
  });

  it("refuses a change that AWS has no way for", () => {
    const api = rest.APIGatewayRestApi;
    const type = (name: string) => ({
      EndpointConfiguration: { types: [name] },
    });
    expect(reject(api, type("EDGE"), type("REGIONAL"))).toContain(
      "its URL would change",
    );
    expect(reject(api, { Policy: "{}" }, {})).toContain("how to remove Policy");
    expect(reject(api, { Description: "a" }, {})).toBeUndefined();
    expect(reject(api, type("EDGE"), undefined)).toBeUndefined();
  });

  it("changes tags by the ARN of the API", async () => {
    live({ tags: { old: "1", "aws:app": "x" } });
    const tag = answer("tagResource");
    const untag = answer("untagResource");
    await update(rest.APIGatewayRestApi, API, "updateRestApi", {
      Tags: { team: "a" },
    });
    const resourceArn = "arn:aws:apigateway:us-west-2::/restapis/api1";
    expect(tag.mock.calls[0]![0]).toEqual({
      resourceArn,
      tags: { team: "a" },
    });
    expect(untag.mock.calls[0]![0]).toEqual({ resourceArn, tagKeys: ["old"] });
    expect(
      (await read(rest.APIGatewayRestApi, API, { Tags: {} })).Tags,
    ).toEqual({ old: "1" });
  });
});

describe("APIGatewayResourceMethod", () => {
  const type = rest.APIGatewayResourceMethod;

  it("sends the authorizer with the type, and escapes names", async () => {
    answer("getMethod", () => ({
      authorizationType: "NONE",
      authorizationScopes: ["read"],
      requestModels: { "application/json": "Order", "text/plain": "Empty" },
    }));
    expect(
      await update(type, METHOD, "updateMethod", {
        AuthorizationType: "CUSTOM",
        AuthorizerId: "a1",
        AuthorizationScopes: ["write"],
        RequestModels: { "application/json": "NewOrder" },
        RequestParameters: { "method.request.querystring.page": true },
      }),
    ).toEqual([
      { op: "replace", path: "/authorizationType", value: "CUSTOM" },
      {
        op: "add",
        path: "/requestParameters/method.request.querystring.page",
        value: "true",
      },
      {
        op: "replace",
        path: "/requestModels/application~1json",
        value: "NewOrder",
      },
      { op: "remove", path: "/requestModels/text~1plain" },
      { op: "replace", path: "/authorizerId", value: "a1" },
      { op: "add", path: "/authorizationScopes", value: "write" },
      { op: "remove", path: "/authorizationScopes", value: "read" },
    ]);
  });

  it("drops the authorizer only with its type", () => {
    const before = { AuthorizationType: "CUSTOM", AuthorizerId: "a1" };
    expect(reject(type, before, { AuthorizationType: "CUSTOM" })).toContain(
      "AuthorizerId",
    );
    expect(reject(type, before, { AuthorizationType: "NONE" })).toBeUndefined();
  });

  it("reads entries that the config doesn't have", async () => {
    answer("getMethod", () => ({
      authorizationType: "NONE",
      requestModels: { "application/json": "Order" },
    }));
    expect(
      await read(type, METHOD, {
        AuthorizationType: "NONE",
        RequestModels: {},
      }),
    ).toEqual({
      ...METHOD,
      AuthorizationType: "NONE",
      RequestModels: { "application/json": "(hidden)" },
    });
  });
});

describe("APIGatewayIntegration", () => {
  const type = rest.APIGatewayIntegration;
  const at = (name: string) => `integration.request.header.${name}`;
  const config = { ...METHOD, Type: "HTTP_PROXY" };

  it("refuses a secret as plain text", async () => {
    await expect(
      declare(type, {
        ...config,
        SecretRequestHeaders: { Authorization: "plain-text" },
      }),
    ).rejects.toThrow('SecretRequestHeaders["Authorization"] must be a cred');
    await expect(
      declare(type, {
        ...config,
        RequestParameters: { [at("Authorization")]: "'plain-text'" },
      }),
    ).rejects.toThrow("Move it from RequestParameters");
    await expect(
      declare(type, {
        ...config,
        RequestParameters: { [at("X-A")]: "'1'" },
        SecretRequestHeaders: { "x-a": secret() },
      }),
    ).rejects.toThrow("in both RequestParameters and SecretRequestHeaders");
    await expect(declare(type, { ...config, Uri: secret() })).rejects.toThrow(
      "Use SecretRequestHeaders",
    );
    // This only says where the value of the request goes.
    await declare(type, {
      ...config,
      RequestParameters: {
        [at("Authorization")]: "method.request.header.Authorization",
      },
      SecretRequestHeaders: { "X-Key": secret() },
    });
  });

  it("hides a live header that the config doesn't have", async () => {
    answer("getIntegration", () => ({
      type: "HTTP_PROXY",
      requestParameters: {
        [at("X-Key")]: "'the-secret'",
        [at("X-Other")]: "'other-secret'",
      },
    }));
    const state = await read(type, METHOD, {
      RequestParameters: {},
      SecretRequestHeaders: { "X-Key": "marker", "X-Gone": "marker" },
    });
    expect(state).toMatchObject({
      RequestParameters: { [at("X-Other")]: "(hidden)" },
      SecretRequestHeaders: { "X-Key": "marker" },
    });
    expect(state.SecretRequestHeaders).not.toHaveProperty("X-Gone");
    expect(JSON.stringify(state)).not.toContain("-secret");
  });

  it("changes only the secret headers that it has", async () => {
    answer("getIntegration", () => ({
      requestParameters: {
        [at("X-Key")]: "'one'",
        [at("X-Old")]: "'two'",
        [at("X-Other")]: "'three'",
      },
    }));
    const patch = { SecretRequestHeaders: { "X-New": "four" } };
    const params = {
      SecretRequestHeaders: { "X-Key": undefined, "X-New": "four" },
    };
    const state = {
      SecretRequestHeaders: { "X-Key": undefined, "X-Old": undefined },
    };
    expect(
      await update(type, METHOD, "updateIntegration", patch, params, state),
    ).toEqual([
      { op: "remove", path: `/requestParameters/${at("X-Old")}` },
      { op: "add", path: `/requestParameters/${at("X-New")}`, value: "'four'" },
    ]);

    // Someone removed the header, and deploy doesn't have its value.
    answer("getIntegration", () => ({ requestParameters: {} }));
    await expect(
      update(type, METHOD, "updateIntegration", patch, params, state),
    ).rejects.toThrow("Deploy a new version of the secret");
  });

  it("refuses a secret that it can't quote, without showing it", async () => {
    answer("getIntegration", missing);
    const error: Error = await create(type, {
      ...config,
      SecretRequestHeaders: { "X-Key": "it's-secret" },
    }).then(
      () => expect.fail(),
      (e) => e,
    );
    expect(error.message).toContain("single quote");
    expect(error.message).not.toContain("secret'");
    expect(error.message).not.toContain("it's");
  });
});

describe("APIGatewayDeployment", () => {
  const type = rest.APIGatewayDeployment;
  const KEY = { ...API, DeploymentId: "d1" };

  it("says what to do when a stage still serves it", async () => {
    answer("deleteDeployment", invalid);
    await expect(remove(type, KEY)).rejects.toBeInstanceOf(
      ResourceDeletionRefusedError,
    );
    answer("deleteDeployment", fail("TooManyRequestsException", 429, "retry"));
    await expect(remove(type, KEY)).rejects.not.toBeInstanceOf(
      ResourceDeletionRefusedError,
    );
  });

  it("finds what the API has, but not the code, on any page", async () => {
    const part = (Resource: any, config: object) => ({
      type: Resource.type,
      config,
    });
    const Triggers = {
      get: part(rest.APIGatewayResourceMethod, METHOD),
      ok: part(rest.APIGatewayMethodResponse, { ...METHOD, StatusCode: "200" }),
      secret: "revision",
    };
    const resources: Record<string, any> = {
      first: {
        items: [
          {
            id: "r1",
            path: "/a",
            resourceMethods: {
              GET: {
                methodResponses: { 200: {}, 404: {} },
                methodIntegration: {
                  requestParameters: { header: "'secret-value'" },
                  integrationResponses: { 200: {} },
                },
              },
            },
          },
        ],
        position: "second",
      },
      second: {
        items: [
          {
            id: "r2",
            path: "/b",
            resourceMethods: { PUT: { methodResponses: { 200: {} } } },
          },
        ],
      },
    };
    const responses: Record<string, any> = {
      first: {
        items: [{ responseType: "THROTTLED", defaultResponse: true }],
        position: "second",
      },
      second: {
        items: [{ responseType: "DEFAULT_4XX", defaultResponse: false }],
      },
    };
    answer("getResources", ({ position = "first" }) => resources[position]);
    answer(
      "getGatewayResponses",
      ({ position = "first" }) => responses[position],
    );
    answer("createDeployment", () => ({ id: "d1" }));
    answer("getDeployment");

    const made = await create(type, { ...API, Triggers });
    expect(made).toEqual({
      DeploymentId: "d1",
      Leftovers: [
        "the method response 404 of GET /a",
        "the integration of GET /a",
        "PUT /b",
        "the gateway response DEFAULT_4XX",
      ],
    });
    const key = { ...KEY, ...made };
    expect(await read(type, key, { Triggers })).toMatchObject(key);

    responses.second.items = [];
    delete resources.first.items[0].resourceMethods.GET.methodResponses[404];
    await expect(read(type, key, { Triggers })).rejects.toThrow(
      "still has the method response 404 of GET /a, the gateway response DEFAULT_4XX, but the API doesn't",
    );
    // An old deployment that left the code stays readable, so it can go.
    await read(type, key, undefined);
  });

  it("doesn't look for other parts without `restApiDeployment`", async () => {
    answer("createDeployment", () => ({ id: "d1" }));
    expect(await create(type, API)).toEqual({
      DeploymentId: "d1",
      Leftovers: [],
    });
  });
});

describe("APIGatewayStage", () => {
  const type = rest.APIGatewayStage;
  const live = (settings: object = {}) =>
    answer("getStage", () => ({
      stageName: "prod",
      deploymentId: "d1",
      ...settings,
    }));
  const config = { ...STAGE, DeploymentId: "d1" };

  it("refuses a secret as plain text", async () => {
    for (const [settings, message] of [
      [{ Variables: { dbPassword: "x" } }, "Move it from Variables"],
      [{ SecretVariables: { a: "x" } }, 'SecretVariables["a"] must be'],
      [
        { Variables: { a: "x" }, SecretVariables: { a: secret() } },
        "in both Variables and SecretVariables",
      ],
      [{ Variables: { a: secret() } }, "Use SecretVariables"],
    ] as const) {
      await expect(declare(type, { ...config, ...settings })).rejects.toThrow(
        message,
      );
    }
  });

  it("configures a new stage, and can go on after a lost answer", async () => {
    const params = {
      ...config,
      AccessLogSettings: { destinationArn: "arn:log", format: "$context.id" },
      MethodSettings: { "*/*": { loggingLevel: "ERROR" } },
      ClientCertificateId: "c1",
    };
    answer("getStage", missing);
    const made = answer("createStage");
    const configure = answer("updateStage", lost);
    const error: ResourceOperationPendingError = await create(
      type,
      params,
    ).then(
      () => expect.fail(),
      (e) => e,
    );
    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    answer("updateStage");
    await create(type, params, error.callbackContext);
    expect(made).toHaveBeenCalledOnce();
    expect(configure.mock.calls.at(-1)![0]).toEqual({
      restApiId: "api1",
      stageName: "prod",
      patchOperations: [
        { op: "replace", path: "/clientCertificateId", value: "c1" },
        {
          op: "add",
          path: "/accessLogSettings/destinationArn",
          value: "arn:log",
        },
        {
          op: "add",
          path: "/accessLogSettings/format",
          value: "$context.id",
        },
        { op: "replace", path: "/*/*/logging/loglevel", value: "ERROR" },
      ],
    });

    // A stage that AWS refuses to configure would be in the way later.
    answer("updateStage", invalid);
    const undo = answer("deleteStage");
    await expect(create(type, params)).rejects.toThrow("BadRequestException");
    expect(undo).toHaveBeenCalledOnce();
    answer("deleteStage", conflict);
    await expect(create(type, params)).rejects.toThrow("delete it yourself");
  });

  it("removes a canary before it moves to another deployment", async () => {
    const current = { percentTraffic: 10, deploymentId: "d2" };
    live({ canarySettings: current });
    const params = {
      DeploymentId: "d3",
      CanarySettings: { percentTraffic: 5, deploymentId: "d4" },
    };
    const call = answer("updateStage");
    await of(type).update!(
      STAGE,
      params,
      params as never,
      {},
      undefined as never,
    );
    expect(
      call.mock.calls.map(([input]) => (input as any).patchOperations),
    ).toEqual([
      [{ op: "remove", path: "/canarySettings" }],
      [{ op: "replace", path: "/deploymentId", value: "d3" }],
      [
        { op: "replace", path: "/canarySettings/percentTraffic", value: "5" },
        { op: "replace", path: "/canarySettings/deploymentId", value: "d4" },
      ],
    ]);

    await expect(
      update(type, STAGE, "updateStage", { DeploymentId: "d3" }),
    ).rejects.toThrow("has a canary that your code doesn't have");
    live({
      canarySettings: { ...current, stageVariableOverrides: { key: "hush" } },
    });
    const error: Error = await update(type, STAGE, "updateStage", params).then(
      () => expect.fail(),
      (e) => e,
    );
    expect(error.message).toContain("stage variables (key)");
    expect(error.message).not.toContain("hush");
  });

  it("finds the settings of a method under another escaping", async () => {
    const stored = { loggingLevel: "INFO", throttlingBurstLimit: 5000 };
    live({
      methodSettings: {
        "orders/GET": stored,
        "*/*": { metricsEnabled: true },
      },
    });
    const wanted = { "~1orders/GET": { loggingLevel: "ERROR" } };
    expect(
      (await read(type, STAGE, { MethodSettings: wanted })).MethodSettings,
    ).toEqual({ "~1orders/GET": { loggingLevel: "INFO" }, "*/*": {} });
    expect(
      await update(type, STAGE, "updateStage", { MethodSettings: wanted }),
    ).toEqual([
      { op: "replace", path: "/orders/GET/logging/loglevel", value: "ERROR" },
      { op: "remove", path: "/*/*" },
    ]);
    expect(
      reject(
        type,
        { MethodSettings: { "*/*": { metricsEnabled: true } } },
        { MethodSettings: { "*/*": {} } },
      ),
    ).toContain("metricsEnabled");
  });

  it("keeps the variables that it doesn't manage", async () => {
    live({ variables: { color: "red", other: "x", key: "hush" } });
    const params = {
      Variables: { color: "blue" },
      SecretVariables: { key: undefined, fresh: "new" },
    };
    expect(await update(type, STAGE, "updateStage", params, params)).toEqual([
      { op: "replace", path: "/variables/color", value: "blue" },
      { op: "replace", path: "/variables/fresh", value: "new" },
    ]);
    const state = await read(type, STAGE, {
      Variables: { color: "blue" },
      SecretVariables: { key: "marker" },
    });
    expect(state).toMatchObject({
      Variables: { color: "(hidden)" },
      SecretVariables: { key: "marker" },
    });
    expect(JSON.stringify(state)).not.toContain("hush");

    const both = { Variables: { a: "1" }, SecretVariables: { b: "m" } };
    expect(reject(type, both, { Variables: { a: "1" } })).toContain(
      "the stage would keep",
    );
    // A variable can become a secret.
    expect(
      reject(type, both, { SecretVariables: { a: "m", b: "m" } }),
    ).toBeUndefined();
  });

  it("waits for the cache, before and after an update", async () => {
    for (const cache of [
      { cacheClusterStatus: "CREATE_IN_PROGRESS" },
      { cacheClusterStatus: "NOT_AVAILABLE", cacheClusterEnabled: true },
      { cacheClusterStatus: "AVAILABLE", cacheClusterEnabled: false },
    ]) {
      live(cache);
      await expect(read(type, STAGE)).rejects.toBeInstanceOf(
        ResourceOperationPendingError,
      );
      await expect(
        update(type, STAGE, "updateStage", { Description: "a" }),
      ).rejects.toBeInstanceOf(ResourceOperationPendingError);
    }
    live({ cacheClusterStatus: "AVAILABLE", cacheClusterEnabled: true });
    await read(type, STAGE);
    live({ cacheClusterStatus: "NOT_AVAILABLE", cacheClusterEnabled: false });
    await read(type, STAGE);
  });

  it("removes the whole access log", async () => {
    live({ accessLogSettings: { destinationArn: "arn:log", format: "x" } });
    expect(
      await update(type, STAGE, "updateStage", {
        AccessLogSettings: undefined,
      }),
    ).toEqual([
      { op: "remove", path: "/accessLogSettings/destinationArn" },
      { op: "remove", path: "/accessLogSettings/format" },
    ]);
  });
});

describe("APIGatewayModel", () => {
  it("compares the schema as JSON", async () => {
    const KEY = { ...API, ModelName: "Order" };
    const Schema = '{"type":"object","title":"Order"}';
    answer("getModel", () => ({
      id: "m1",
      schema: '{\n  "title": "Order",\n  "type": "object"\n}',
    }));
    const type = rest.APIGatewayModel;
    expect(await read(type, KEY, { Schema })).toMatchObject({
      Schema,
      ModelId: "m1",
    });
    expect(await update(type, KEY, "updateModel", { Schema })).toEqual([]);
    const other = '{"type":"string"}';
    expect(await update(type, KEY, "updateModel", { Schema: other })).toEqual([
      { op: "replace", path: "/schema", value: other },
    ]);
  });
});

describe("APIGatewayAuthorizer", () => {
  const type = rest.APIGatewayAuthorizer;
  const KEY = { ...API, AuthorizerId: "a1" };
  const config = { ...API, AuthorizerName: "users" };

  it("needs the params of its type", async () => {
    await expect(
      declare(type, { ...config, Type: "TOKEN", ProviderARNs: ["arn:pool"] }),
    ).rejects.toThrow("TOKEN can't have ProviderARNs");
    await expect(declare(type, { ...config, Type: "JWT" })).rejects.toThrow(
      "needs JwtConfiguration",
    );
    await declare(type, { ...config, Type: "REQUEST", AuthorizerUri: "arn:x" });
  });

  it("adds a user pool before it removes another", async () => {
    answer("getAuthorizer", () => ({
      providerARNs: ["arn:a", "arn:b"],
      identitySource: "method.request.header.Authorization",
    }));
    expect(
      await update(type, KEY, "updateAuthorizer", {
        ProviderARNs: ["arn:b", "arn:c"],
        IdentitySource: undefined,
      }),
    ).toEqual([
      { op: "remove", path: "/identitySource" },
      { op: "add", path: "/providerARNs", value: "arn:c" },
      { op: "remove", path: "/providerARNs", value: "arn:a" },
    ]);
  });

  it("changes its type only between the ones for Lambda", () => {
    const to = (Type: string) => reject(type, { Type: "TOKEN" }, { Type });
    expect(to("REQUEST")).toBeUndefined();
    expect(to("COGNITO_USER_POOLS")).toContain("Declare another authorizer");
  });
});

describe("APIGatewayGatewayResponse", () => {
  const type = rest.APIGatewayGatewayResponse;
  const KEY = { ...API, ResponseType: "THROTTLED" };

  it("counts the default of AWS as no response", async () => {
    answer("getGatewayResponse", () => ({
      defaultResponse: true,
      statusCode: "429",
    }));
    const put = answer("putGatewayResponse");
    const gone = answer("deleteGatewayResponse");
    await create(type, KEY);
    expect(put).toHaveBeenCalledOnce();
    await expect(read(type, KEY)).rejects.toBeInstanceOf(ResourceNotFoundError);
    await remove(type, KEY);
    expect(gone).not.toHaveBeenCalled();

    answer("getGatewayResponse", () => ({ statusCode: "429" }));
    expect(await read(type, KEY, { StatusCode: "430" })).toEqual({
      ...KEY,
      StatusCode: "429",
    });
    await remove(type, KEY);
    expect(gone).toHaveBeenCalledOnce();
  });
});

describe("APIGatewayUsagePlan", () => {
  const type = rest.APIGatewayUsagePlan;
  const KEY = { UsagePlanId: "p1" };
  const stage = (name: string, throttle?: object) => ({
    apiId: "api1",
    stage: name,
    ...(throttle && { throttle }),
  });

  it("sets the product code, and makes one plan", async () => {
    const params = { UsagePlanName: "basic", ProductCode: "code" };
    const made = answer("createUsagePlan", () => ({ id: "p1" }));
    answer("updateUsagePlan", fail("TooManyRequestsException", 429, "retry"));
    const error: ResourceOperationPendingError = await create(
      type,
      params,
    ).then(
      () => expect.fail(),
      (e) => e,
    );
    const call = answer("updateUsagePlan");
    expect(await create(type, params, error.callbackContext)).toEqual(KEY);
    expect(made).toHaveBeenCalledOnce();
    expect(call.mock.calls.at(-1)![0]).toEqual({
      usagePlanId: "p1",
      patchOperations: [{ op: "add", path: "/productCode", value: "code" }],
    });
  });

  it("removes the stages before it deletes the plan", async () => {
    let stages: object[] = [stage("dev"), stage("prod", { "/a/GET": {} })];
    const calls: unknown[] = [];
    answer("getUsagePlan", () => ({ apiStages: stages }));
    const fake = (update: () => void, deletePlan: () => void = () => {}) => {
      calls.length = 0;
      answer("updateUsagePlan", ({ patchOperations }) => {
        calls.push(patchOperations);
        update();
      });
      answer("deleteUsagePlan", () => {
        calls.push("delete");
        if (stages.length > 0) invalid();
        deletePlan();
      });
    };
    const removals = [
      { op: "remove", path: "/apiStages", value: "api1:dev" },
      { op: "remove", path: "/apiStages", value: "api1:prod" },
    ];

    // AWS takes one update each 20 seconds.
    fake(fail("LimitExceededException", 429, "retry"));
    await expect(remove(type, KEY)).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
    expect(calls).toEqual([removals]);

    // The deploy stops after the stages are gone.
    fake(() => (stages = []), lost);
    await expect(remove(type, KEY)).rejects.toThrow();
    expect(calls).toEqual([removals, "delete"]);

    fake(() => {});
    await remove(type, KEY);
    expect(calls).toEqual(["delete"]);

    // Someone else deletes the plan during each step.
    stages = [stage("dev")];
    fake(missing);
    answer("deleteUsagePlan", missing);
    await remove(type, KEY);
    answer("getUsagePlan", missing);
    await remove(type, KEY);
  });

  it("deletes a new plan with stages when AWS refuses its settings", async () => {
    answer("createUsagePlan", () => ({ id: "p1" }));
    answer("getUsagePlan", () => ({ apiStages: [stage("dev")] }));
    const sent: string[] = [];
    answer("updateUsagePlan", ({ patchOperations: [{ path }] }) => {
      sent.push(path);
      if (path === "/productCode") invalid();
    });
    answer("deleteUsagePlan", () => sent.push("delete"));
    await expect(
      create(type, {
        UsagePlanName: "basic",
        ApiStages: [stage("dev")],
        ProductCode: "code",
      }),
    ).rejects.toThrow("BadRequestException");
    expect(sent).toEqual(["/productCode", "/apiStages", "delete"]);
  });

  it("changes stages and limits in one update", async () => {
    answer("getUsagePlan", () => ({
      name: "basic",
      apiStages: [stage("dev"), stage("prod")],
      throttle: { burstLimit: 1, rateLimit: 2 },
      quota: { limit: 10, period: "DAY" },
    }));
    const call = answer("updateUsagePlan");
    const patch = {
      ApiStages: [stage("prod"), stage("v2")],
      Throttle: undefined,
      Quota: { limit: 20, period: "DAY", offset: 1 },
    };
    expect(await update(type, KEY, "updateUsagePlan", patch)).toEqual([
      { op: "add", path: "/apiStages", value: "api1:v2" },
      { op: "remove", path: "/apiStages", value: "api1:dev" },
      { op: "remove", path: "/throttle" },
      { op: "replace", path: "/quota/limit", value: "20" },
      { op: "add", path: "/quota/offset", value: "1" },
    ]);
    expect(call).toHaveBeenCalledOnce();
  });

  it("refuses to change the limits of single methods", async () => {
    const limits = { "/orders/GET": { rateLimit: 1 } };
    const more = { "/orders/GET": { rateLimit: 9 } };
    const change = (before: object, after: object) =>
      reject(type, { ApiStages: [before] }, { ApiStages: [after] });
    const message = "only when it creates the usage plan";
    expect(change(stage("prod", limits), stage("prod", more))).toContain(
      message,
    );
    expect(change(stage("prod", limits), stage("prod"))).toContain(message);
    expect(change(stage("dev"), stage("prod", limits))).toContain(message);
    expect(change(stage("prod", limits), stage("dev"))).toBeUndefined();
    expect(
      change(stage("prod", limits), stage("prod", limits)),
    ).toBeUndefined();

    // Someone else changed them.
    answer("getUsagePlan", () => ({ apiStages: [stage("prod", more)] }));
    await expect(
      update(type, KEY, "updateUsagePlan", {
        ApiStages: [stage("prod", limits)],
      }),
    ).rejects.toThrow(message);
  });
});

describe("APIGatewayApiKey", () => {
  const type = rest.APIGatewayApiKey;
  const KEY = { ApiKeyId: "k1" };
  const VALUE = "abcdefghijklmnopqrst1";
  const live = (value = VALUE) =>
    answer("getApiKey", ({ includeValue }) => ({
      id: "k1",
      enabled: true,
      ...(includeValue && { value }),
    }));

  it("never shows its value", async () => {
    await expect(
      declare(type, { Enabled: true, Value: VALUE }),
    ).rejects.toThrow("Value must be a credential");

    const made = answer("createApiKey", () => ({ id: "k1", value: VALUE }));
    const error: Error = await create(type, {
      Enabled: true,
      Value: "short-secret",
    }).then(
      () => expect.fail(),
      (e) => e,
    );
    expect(error.message).toContain("20 to 128 letters and digits");
    expect(error.message).not.toContain("short-secret");
    expect(made).not.toHaveBeenCalled();
    expect(await create(type, { Enabled: true })).toEqual({
      ApiKeyId: "k1",
      KeyValue: VALUE,
    });

    const get = live();
    expect(await read(type, KEY, { Enabled: true })).toEqual({
      ApiKeyId: "k1",
      Enabled: true,
      Tags: {},
    });
    expect(get.mock.calls[0]![0]).toEqual({
      apiKey: "k1",
      includeValue: false,
    });
  });

  it("refuses another value, but takes the same one again", async () => {
    live();
    await expect(
      update(type, KEY, "updateApiKey", { Value: "zyxwvutsrqponmlkjihg1" }),
    ).rejects.toThrow("can't change the value of the API key k1");
    expect(
      await update(type, KEY, "updateApiKey", { Value: VALUE, Enabled: false }),
    ).toEqual([{ op: "replace", path: "/enabled", value: "false" }]);
  });
});

describe("APIGatewayDomainName", () => {
  const type = rest.APIGatewayDomainName;
  const KEY = { DomainName: "api.example.com" };
  const live = (settings: object = {}) =>
    answer("getDomainName", () => ({
      domainName: "api.example.com",
      domainNameStatus: "AVAILABLE",
      certificateArn: "arn:edge",
      endpointConfiguration: { types: ["EDGE"] },
      ...settings,
    }));
  const types = (...list: string[]) => ({
    EndpointConfiguration: { types: list },
  });

  it("keeps the old host name until the new one is there", async () => {
    live();
    expect(
      await update(type, KEY, "updateDomainName", {
        RegionalCertificateArn: "arn:regional",
        ...types("EDGE", "REGIONAL"),
      }),
    ).toEqual([
      { op: "add", path: "/regionalCertificateArn", value: "arn:regional" },
      { op: "add", path: "/endpointConfiguration/types", value: "REGIONAL" },
    ]);
    const message = "take away the host name";
    expect(reject(type, types("EDGE"), types("REGIONAL"))).toContain(message);
    expect(
      reject(type, types("EDGE", "REGIONAL"), types("REGIONAL")),
    ).toBeUndefined();
    await expect(
      update(type, KEY, "updateDomainName", types("REGIONAL")),
    ).rejects.toThrow(message);
  });

  it("sends removals alone, once the domain is ready", async () => {
    const both = {
      regionalCertificateArn: "arn:regional",
      endpointConfiguration: { types: ["EDGE", "REGIONAL"] },
    };
    live(both);
    const patch = {
      CertificateArn: undefined,
      SecurityPolicy: "TLS_1_2",
      ...types("REGIONAL"),
    };
    const call = answer("updateDomainName");
    const attempt = () =>
      of(type).update!(KEY, patch, patch as never, {}, undefined as never);
    await expect(attempt()).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
    live({ ...both, domainNameStatus: "UPDATING", securityPolicy: "TLS_1_2" });
    await expect(attempt()).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
    expect(call).toHaveBeenCalledOnce();
    live({ ...both, securityPolicy: "TLS_1_2" });
    await attempt();
    expect(
      call.mock.calls.map(([input]) => (input as any).patchOperations),
    ).toEqual([
      [{ op: "replace", path: "/securityPolicy", value: "TLS_1_2" }],
      [
        { op: "remove", path: "/certificateArn" },
        {
          op: "remove",
          path: "/endpointConfiguration/types",
          value: "EDGE",
        },
      ],
    ]);
  });

  it("removes mutual TLS", async () => {
    live({
      mutualTlsAuthentication: {
        truststoreUri: "s3://b/k",
        truststoreVersion: "1",
        truststoreWarnings: ["old"],
      },
    });
    expect(
      await update(type, KEY, "updateDomainName", {
        MutualTlsAuthentication: undefined,
      }),
    ).toEqual([
      { op: "remove", path: "/mutualTlsAuthentication/truststoreVersion" },
      { op: "remove", path: "/mutualTlsAuthentication/truststoreUri" },
    ]);
  });

  it("returns a domain that waits for its owner", async () => {
    live({ domainNameStatus: "PENDING_OWNERSHIP_VERIFICATION" });
    expect((await read(type, KEY)).DomainNameStatus).toBe(
      "PENDING_OWNERSHIP_VERIFICATION",
    );
    live({ domainNameStatus: "FAILED" });
    await expect(read(type, KEY)).rejects.toThrow("FAILED");
  });
});

describe("APIGatewayBasePathMapping", () => {
  it("reads no stage as (none)", async () => {
    const KEY = { DomainName: "api.example.com", BasePath: "v1" };
    const type = rest.APIGatewayBasePathMapping;
    answer("getBasePathMapping", () => ({ restApiId: "api1" }));
    const params = { RestApiId: "api1", Stage: "(none)" };
    expect(await read(type, KEY, params)).toEqual({ ...KEY, ...params });
    expect(
      await update(type, KEY, "updateBasePathMapping", {
        RestApiId: "api2",
        Stage: "prod",
      }),
    ).toEqual([
      { op: "replace", path: "/restapiId", value: "api2" },
      { op: "replace", path: "/stage", value: "prod" },
    ]);
  });
});
