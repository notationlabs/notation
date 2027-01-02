import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STSClient } from "@aws-sdk/client-sts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AwsError,
  AwsNetworkError,
} from "@notation/blueprints-aws-api-gateway";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph, type BaseResource } from "@notation/resource";
import { sources } from "@notation/std/resources";
import * as rest from "src/resources/api-gateway-rest";
import { apiGatewayClient } from "src/resources/api-gateway-rest/client";
import { refuseCalls } from "./refuse-calls";

// These tests run whole deploys, because the engine decides what gets into the
// state, in which order changes happen and what an interrupted create owns. AWS
// is faked at its client.

const scope = { app: "shop", stage: "dev" };
const HEADER = "header-secret-value-1";
const HEADER_2 = "header-secret-value-2";
const VARIABLE = "variable-secret-value-1";
const KEY = "apikeysecretvalue00001";
const MADE_KEY = "keythatapigatewaymade01";

type Entry = Record<string, any>;

let directory: string;
let runtime: NodeDurableRuntime;
/** The resources that AWS has, by a path such as `api1/stage/prod`. */
let live: Map<string, Entry>;
let count: number;
let writes: [method: string, input: Entry][];
let output: string;
let executions: number;
/** Runs after the fake made a change, such as to lose its answer. */
let afterWrite: (method: string, input: Entry) => void;

const fail = (
  code: string,
  kind: "not found" | "already exists" | "refused",
  status: number,
) =>
  new AwsError({
    service: "api-gateway",
    call: "AnyCall",
    message: `AWS says ${code}.`,
    code,
    status,
    matched: { kind, code, status },
  });

const get = (path: string) => {
  const entry = live.get(path);
  if (!entry) throw fail("NotFoundException", "not found", 404);
  return structuredClone(entry);
};
const add = (path: string, entry: Entry) => {
  live.set(
    path,
    Object.fromEntries(
      Object.entries(entry).filter(([, value]) => value !== undefined),
    ),
  );
  return get(path);
};
const withId = (prefix: string, entry: Entry) => {
  const id = `id${++count}`;
  return add(`${prefix}/${id}`, { ...entry, id });
};
const removeAll = (path: string) => {
  get(path);
  for (const other of live.keys()) {
    if (other === path || other.startsWith(`${path}/`)) live.delete(other);
  }
};
const under = (prefix: string) =>
  [...live.entries()].filter(([path]) => path.startsWith(`${prefix}/`));

/** Applies JSON Patch operations whose paths have the names of the fields. */
function patch(path: string, operations: Entry[]) {
  get(path);
  for (const { op, path: pointer, value } of operations) {
    const names = pointer
      .slice(1)
      .split("/")
      .map((name: string) => name.replace(/~1/g, "/").replace(/~0/g, "~"));
    const last = names.pop();
    let target = live.get(path)!;
    for (const name of names) target = target[name] ??= {};
    if (op === "remove") delete target[last];
    else target[last] = value;
  }
  return get(path);
}

const at = {
  method: (i: Entry) => `${i.restApiId}/method/${i.resourceId}/${i.httpMethod}`,
  integration: (i: Entry) =>
    `${i.restApiId}/integration/${i.resourceId}/${i.httpMethod}`,
  deployment: (i: Entry) => `${i.restApiId}/deployment/${i.deploymentId}`,
  stage: (i: Entry) => `${i.restApiId}/stage/${i.stageName}`,
  methodResponse: (i: Entry) =>
    `${i.restApiId}/answer/${i.resourceId}/${i.httpMethod}/${i.statusCode}`,
  integrationResponse: (i: Entry) =>
    `${i.restApiId}/fill/${i.resourceId}/${i.httpMethod}/${i.statusCode}`,
  gatewayResponse: (i: Entry) => `${i.restApiId}/gateway/${i.responseType}`,
};

/** The entries right below a path, by the last part of their own path. */
const entriesOf = (prefix: string) =>
  Object.fromEntries(
    under(prefix).map(([path, entry]) => [path.split("/").at(-1)!, entry]),
  );

/** The resources of an API as `embed: ["methods"]` returns them. */
const methodsOf = (restApiId: string) =>
  under(`${restApiId}/resource`).map(([, resource]) => ({
    ...resource,
    resourceMethods: Object.fromEntries(
      Object.entries(entriesOf(`${restApiId}/method/${resource.id}`)).map(
        ([name, method]) => {
          const key = `${resource.id}/${name}`;
          const integration = live.get(`${restApiId}/integration/${key}`);
          return [
            name,
            {
              ...method,
              methodResponses: entriesOf(`${restApiId}/answer/${key}`),
              methodIntegration: integration && {
                ...integration,
                integrationResponses: entriesOf(`${restApiId}/fill/${key}`),
              },
            },
          ];
        },
      ),
    ),
  }));
const customResponses = (restApiId: string) =>
  under(`${restApiId}/gateway`).map(([, entry]) => entry);

const answers: Record<string, (input: any) => unknown> = {
  createRestApi(input) {
    const id = `api${++count}`;
    add(`${id}/resource/root${id}`, { id: `root${id}`, path: "/" });
    return add(id, { ...input, id, rootResourceId: `root${id}` });
  },
  getRestApi: ({ restApiId }) => get(restApiId),
  updateRestApi: (input) => patch(input.restApiId, input.patchOperations),
  deleteRestApi: ({ restApiId }) => removeAll(restApiId),

  createResource({ restApiId, parentId, pathPart }) {
    const parent = get(`${restApiId}/resource/${parentId}`);
    return withId(`${restApiId}/resource`, {
      parentId,
      pathPart,
      path: `${parent.path.replace(/\/$/, "")}/${pathPart}`,
    });
  },
  getResource: (i) => get(`${i.restApiId}/resource/${i.resourceId}`),
  getResources: ({ restApiId }) => ({ items: methodsOf(restApiId) }),
  deleteResource: (i) => removeAll(`${i.restApiId}/resource/${i.resourceId}`),

  putMethod: (input) => add(at.method(input), input),
  getMethod: (input) => get(at.method(input)),
  updateMethod: (input) => patch(at.method(input), input.patchOperations),
  deleteMethod: (input) => removeAll(at.method(input)),

  putIntegration: ({ integrationHttpMethod, ...input }) =>
    add(at.integration(input), { ...input, httpMethod: integrationHttpMethod }),
  getIntegration: (input) => get(at.integration(input)),
  updateIntegration: (input) =>
    patch(at.integration(input), input.patchOperations),
  deleteIntegration: (input) => removeAll(at.integration(input)),

  putMethodResponse: (input) => add(at.methodResponse(input), input),
  getMethodResponse: (input) => get(at.methodResponse(input)),
  deleteMethodResponse: (input) => removeAll(at.methodResponse(input)),

  putIntegrationResponse: (input) => add(at.integrationResponse(input), input),
  getIntegrationResponse: (input) => get(at.integrationResponse(input)),
  deleteIntegrationResponse: (input) =>
    removeAll(at.integrationResponse(input)),

  putGatewayResponse: (input) => add(at.gatewayResponse(input), input),
  getGatewayResponse: (input) =>
    live.get(at.gatewayResponse(input)) ?? { ...input, defaultResponse: true },
  getGatewayResponses: ({ restApiId }) => ({
    items: [
      { responseType: "THROTTLED", defaultResponse: true },
      ...customResponses(restApiId),
    ],
  }),
  deleteGatewayResponse: (input) => removeAll(at.gatewayResponse(input)),

  createDeployment({ restApiId, description }) {
    const copy = structuredClone({
      resources: methodsOf(restApiId),
      responses: customResponses(restApiId),
    });
    return withId(`${restApiId}/deployment`, { description, copy });
  },
  getDeployment: (input) => get(at.deployment(input)),
  updateDeployment: (input) =>
    patch(at.deployment(input), input.patchOperations),
  deleteDeployment(input) {
    const used = under(`${input.restApiId}/stage`).some(
      ([, stage]) => stage.deploymentId === input.deploymentId,
    );
    if (used) throw fail("BadRequestException", "refused", 400);
    removeAll(at.deployment(input));
  },

  createStage(input) {
    get(at.deployment(input));
    return add(at.stage(input), input);
  },
  getStage: (input) => get(at.stage(input)),
  updateStage: (input) => patch(at.stage(input), input.patchOperations),
  deleteStage: (input) => removeAll(at.stage(input)),

  createApiKey: (input) =>
    withId("key", { value: MADE_KEY, ...defined(input) }),
  getApiKey({ apiKey, includeValue }) {
    const { value, ...entry } = get(`key/${apiKey}`);
    return includeValue ? { ...entry, value } : entry;
  },
  updateApiKey: (input) => patch(`key/${input.apiKey}`, input.patchOperations),
  deleteApiKey: ({ apiKey }) => removeAll(`key/${apiKey}`),

  createUsagePlan: (input) => withId("plan", input),
  getUsagePlan: ({ usagePlanId }) => get(`plan/${usagePlanId}`),
  updateUsagePlan({ usagePlanId, patchOperations }) {
    get(`plan/${usagePlanId}`);
    const plan = live.get(`plan/${usagePlanId}`)!;
    for (const { op, path, value } of patchOperations) {
      expect([op, path]).toEqual(["remove", "/apiStages"]);
      plan.apiStages = plan.apiStages.filter(
        (entry: Entry) => `${entry.apiId}:${entry.stage}` !== value,
      );
    }
  },
  deleteUsagePlan({ usagePlanId }) {
    if (get(`plan/${usagePlanId}`).apiStages?.length > 0) {
      throw fail("BadRequestException", "refused", 400);
    }
    removeAll(`plan/${usagePlanId}`);
  },
};

const defined = (input: Entry) =>
  Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );

beforeEach(() => {
  vi.stubEnv("AWS_PROFILE", undefined);
  vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
  vi.stubEnv("HEADER_SECRET", HEADER);
  vi.stubEnv("VARIABLE_SECRET", VARIABLE);
  vi.stubEnv("KEY_SECRET", KEY);
  // Deploy checks the account with the built package, which shares this client.
  vi.spyOn(STSClient.prototype, "send").mockImplementation(async () => ({
    Account: "123456789012",
    Arn: "arn:aws:iam::123456789012:user/test",
  }));
  directory = mkdtempSync(join(tmpdir(), "rest-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: join(directory, "state.db"),
  });
  live = new Map();
  count = 0;
  writes = [];
  output = "";
  executions = 0;
  afterWrite = () => {};
  refuseCalls(apiGatewayClient());
  for (const [method, answer] of Object.entries(answers)) {
    vi.spyOn(apiGatewayClient() as any, method).mockImplementation(
      async (input: any) => {
        if (method.startsWith("get")) return answer(input);
        writes.push([method, input]);
        const result = answer(input) ?? {};
        afterWrite(method, input);
        return result;
      },
    );
  }
});

afterEach(() => {
  runtime.close();
  rmSync(directory, { recursive: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const classes = Object.values(rest).filter(
  (value) => typeof value === "function" && "type" in value,
) as never;

async function run(workflowId: "deploy" | "destroy", declare: () => void) {
  const { resources } = await collectResourceGraph(declare, { scope });
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry(classes),
    emit: (event: unknown) => {
      output += JSON.stringify(event);
    },
    executionId: `${workflowId}-${++executions}`,
    params: { approval: "all" as const },
  };
  writes = [];
  try {
    await (workflowId === "deploy"
      ? runHoldingDeployment({ ...options, workflowId })
      : runHoldingDeployment({ ...options, workflowId }));
  } catch (error) {
    for (let cause: any = error; cause; cause = cause.cause) {
      output += `${cause.message}\n${cause.stack}\n`;
    }
    throw error;
  }
}

/** Everything that the deploys stored or reported. */
const recorded = () =>
  output +
  readdirSync(directory)
    .map((file) => readFileSync(join(directory, file), "latin1"))
    .join("");

const methods = () => writes.map(([method]) => method);
const sent = (method: string) =>
  writes.filter(([name]) => name === method).map(([, input]) => input);
const stage = () => [...live].find(([path]) => path.includes("/stage/"))![1];
const deployments = () =>
  [...live.keys()].filter((path) => path.includes("/deployment/"));

const secret = (key: string, version = "1") =>
  new sources.Env(key, { config: { key, version } }).credentials.value;

type Options = {
  uri?: string;
  orders?: boolean;
  version?: string;
  headerVersion?: string;
  apiName?: string;
};

function shop({
  uri = "https://backend.example.com",
  orders = false,
  version,
  headerVersion = "1",
  apiName = "shop",
}: Options = {}) {
  const header = secret("HEADER_SECRET", headerVersion);
  const api = new rest.APIGatewayRestApi("api", {
    config: { RestApiName: apiName },
  });
  const RestApiId = api.outputRef("RestApiId");
  const parts: BaseResource[] = [];
  const answerAt = (id: string, ResourceId: any) => {
    const method = new rest.APIGatewayResourceMethod(`${id}-get`, {
      config: {
        RestApiId,
        ResourceId,
        HttpMethod: "GET",
        AuthorizationType: "NONE",
      },
    });
    const integration = new rest.APIGatewayIntegration(`${id}-backend`, {
      config: {
        RestApiId,
        ResourceId,
        HttpMethod: method.outputRef("HttpMethod"),
        Type: "HTTP_PROXY",
        BackendHttpMethod: "GET",
        Uri: uri,
        SecretRequestHeaders: { "X-Origin-Verify": header },
      },
    });
    parts.push(method, integration);
  };
  answerAt("root", api.outputRef("RootResourceId"));
  if (orders) {
    const path = new rest.APIGatewayResource("orders", {
      config: {
        RestApiId,
        ParentId: api.outputRef("RootResourceId"),
        PathPart: "orders",
      },
    });
    parts.push(path);
    answerAt("orders", path.outputRef("ResourceId"));
  }
  const deployment = rest.restApiDeployment("release", {
    restApiId: RestApiId,
    of: parts,
    version,
  });
  new rest.APIGatewayStage("prod", {
    config: {
      RestApiId,
      StageName: "prod",
      DeploymentId: deployment.outputRef("DeploymentId"),
      Variables: { color: "blue" },
      SecretVariables: { signing: secret("VARIABLE_SECRET") },
    },
  });
}

it("keeps the secrets out of the state, the events and the errors", async () => {
  const declare = (options?: Options) => () => {
    shop(options);
    new rest.APIGatewayApiKey("given", {
      config: { Enabled: true, Value: secret("KEY_SECRET") },
    });
    new rest.APIGatewayApiKey("made", { config: { Enabled: true } });
  };
  await run("deploy", declare());
  expect(sent("putIntegration")[0]!.requestParameters).toEqual({
    "integration.request.header.X-Origin-Verify": `'${HEADER}'`,
  });
  expect(sent("createStage")[0]!.variables).toEqual({
    color: "blue",
    signing: VARIABLE,
  });
  expect(
    sent("createApiKey")
      .map(({ value }) => value)
      .sort(),
  ).toEqual([KEY, undefined]);

  await run("deploy", declare());
  expect(writes).toEqual([]);

  // A new version of the secret reaches the API, and callers.
  vi.stubEnv("HEADER_SECRET", HEADER_2);
  await run("deploy", declare({ headerVersion: "2" }));
  expect(sent("updateIntegration")).toMatchObject([
    {
      patchOperations: [
        {
          op: "replace",
          path: "/requestParameters/integration.request.header.X-Origin-Verify",
          value: `'${HEADER_2}'`,
        },
      ],
    },
  ]);
  expect(methods()).toContain("createDeployment");
  expect(stage().variables).toEqual({ color: "blue", signing: VARIABLE });

  // AWS quotes the request in its refusal.
  vi.stubEnv("HEADER_SECRET", HEADER);
  afterWrite = (method) => {
    if (method !== "updateIntegration") return;
    throw new AwsError({
      service: "api-gateway",
      call: "UpdateIntegration",
      message: `The value '${HEADER}' is not valid`,
      code: "BadRequestException",
      status: 400,
    });
  };
  await expect(
    run("deploy", declare({ headerVersion: "3" })),
  ).rejects.toThrow();

  const text = recorded();
  expect(text).toContain("X-Origin-Verify");
  for (const value of [HEADER, HEADER_2, VARIABLE, KEY, MADE_KEY]) {
    expect(text).not.toContain(value);
  }
});

it("gives the value of an API key to another resource", async () => {
  const declare = (stored: boolean) => () => {
    const key = new rest.APIGatewayApiKey("key", { config: { Enabled: true } });
    if (!stored) return;
    const api = new rest.APIGatewayRestApi("api", {
      config: { RestApiName: "shop" },
    });
    new rest.APIGatewayIntegration("backend", {
      config: {
        RestApiId: api.outputRef("RestApiId"),
        ResourceId: api.outputRef("RootResourceId"),
        HttpMethod: "GET",
        Type: "HTTP_PROXY",
        SecretRequestHeaders: { "X-Api-Key": key.credentials.KeyValue },
      },
    });
  };
  await run("deploy", declare(false));
  // A later deploy reads the value, and makes no other key.
  await run("deploy", declare(true));
  expect(methods()).not.toContain("createApiKey");
  expect(sent("putIntegration")[0]!.requestParameters).toEqual({
    "integration.request.header.X-Api-Key": `'${MADE_KEY}'`,
  });
  expect(recorded()).not.toContain(MADE_KEY);
});

it("makes another deployment when the API changes", async () => {
  await run("deploy", () => shop());
  const [first] = deployments();

  for (const options of [
    { uri: "https://v2.example.com" },
    { uri: "https://v2.example.com", orders: true },
    { uri: "https://v2.example.com", orders: true, apiName: "store" },
  ]) {
    const before = stage().deploymentId;
    await run("deploy", () => shop(options));
    expect(sent("createDeployment")).toHaveLength(1);
    expect(stage().deploymentId).not.toBe(before);
    // The old one goes after the stage has left it.
    const order = methods();
    expect(order.indexOf("createDeployment")).toBeLessThan(
      order.indexOf("updateStage"),
    );
    expect(order.indexOf("updateStage")).toBeLessThan(
      order.indexOf("deleteDeployment"),
    );
    // The deployment has every change of this deploy.
    expect(order.indexOf("createDeployment")).toBeGreaterThan(
      Math.max(
        order.lastIndexOf("updateIntegration"),
        order.lastIndexOf("putIntegration"),
      ),
    );
    expect(deployments()).toHaveLength(1);
    expect(deployments()).not.toContain(first);
    await run("deploy", () => shop(options));
    expect(writes).toEqual([]);
  }

  await run("destroy", () =>
    shop({ uri: "https://v2.example.com", orders: true, apiName: "store" }),
  );
  expect([...live.keys()]).toEqual([]);
});

it("doesn't leave an old secret in the deployment", async () => {
  vi.stubEnv("NOTATION_TRACK_KEY", "track-key");
  const declare = (track: boolean, version?: string) => () => {
    const source = new sources.Env("origin", {
      config: { key: "HEADER_SECRET", ...(track && { track: "hmac" }) },
    });
    const api = new rest.APIGatewayRestApi("api", {
      config: { RestApiName: "shop" },
    });
    const RestApiId = api.outputRef("RestApiId");
    const backend = new rest.APIGatewayIntegration("backend", {
      config: {
        RestApiId,
        ResourceId: api.outputRef("RootResourceId"),
        HttpMethod: "GET",
        Type: "HTTP_PROXY",
        SecretRequestHeaders: { "X-Origin-Verify": source.credentials.value },
      },
    });
    rest.restApiDeployment("release", {
      restApiId: RestApiId,
      of: [backend],
      version,
    });
  };
  await run("deploy", declare(true));
  await run("deploy", declare(true));
  expect(writes).toEqual([]);

  vi.stubEnv("HEADER_SECRET", HEADER_2);
  await expect(run("deploy", declare(true))).rejects.toThrow(
    "The secret std:env:origin can have a new value",
  );
  await run("deploy", declare(true, "2"));
  expect(sent("createDeployment")).toHaveLength(1);
  expect(methods().indexOf("updateIntegration")).toBeLessThan(
    methods().indexOf("createDeployment"),
  );
  await run("deploy", declare(true, "2"));
  expect(writes).toEqual([]);

  // Without `track`, deploy can't know whether the value is the same.
  await run("deploy", declare(false, "2"));
  await expect(run("deploy", declare(false, "2"))).rejects.toThrow(
    "set `track` or `version` on the secret",
  );
});

it("reports a deployment that still answers a removed method", async () => {
  await run("deploy", () => shop({ orders: true }));
  await run("deploy", () => shop());
  await expect(run("deploy", () => shop())).rejects.toThrow(
    "still has GET /orders, but the API doesn't",
  );
  await run("deploy", () => shop({ version: "2" }));
  await run("deploy", () => shop({ version: "2" }));
  expect(writes).toEqual([]);
});

const PARTS = {
  gateway: "the gateway response DEFAULT_4XX",
  integration: "the integration of GET /",
  answer: "the method response 200 of GET /",
  fill: "the integration response 200 of GET /",
};
type PartName = keyof typeof PARTS;

/** Declares an API with one method, and with each part that isn't left out. */
function answers200(without?: PartName, version?: string) {
  const api = new rest.APIGatewayRestApi("api", {
    config: { RestApiName: "shop" },
  });
  const key = {
    RestApiId: api.outputRef("RestApiId"),
    ResourceId: api.outputRef("RootResourceId"),
  };
  const method = new rest.APIGatewayResourceMethod("get", {
    config: { ...key, HttpMethod: "GET", AuthorizationType: "NONE" },
  });
  const HttpMethod = method.outputRef("HttpMethod");
  const declare: Record<PartName, () => BaseResource> = {
    gateway: () =>
      new rest.APIGatewayGatewayResponse("denied", {
        config: { RestApiId: key.RestApiId, ResponseType: "DEFAULT_4XX" },
      }),
    integration: () =>
      new rest.APIGatewayIntegration("mock", {
        config: { ...key, HttpMethod, Type: "MOCK" },
      }),
    answer: () =>
      new rest.APIGatewayMethodResponse("ok", {
        config: { ...key, HttpMethod, StatusCode: "200" },
      }),
    fill: () =>
      new rest.APIGatewayIntegrationResponse("fill", {
        config: { ...key, HttpMethod, StatusCode: "200" },
      }),
  };
  const release = rest.restApiDeployment("release", {
    restApiId: key.RestApiId,
    of: [
      method,
      ...(Object.keys(declare) as PartName[])
        .filter((name) => name !== without)
        .map((name) => declare[name]()),
    ],
    version,
  });
  new rest.APIGatewayStage("prod", {
    config: {
      RestApiId: key.RestApiId,
      StageName: "prod",
      DeploymentId: release.outputRef("DeploymentId"),
    },
  });
}

/** What the deployment of the stage copied. */
const served = () => {
  const { restApiId, deploymentId } = stage();
  return live.get(at.deployment({ restApiId, deploymentId }))!.copy;
};

it.each(Object.keys(PARTS) as PartName[])(
  "reports a deployment that still has a removed part: %s",
  async (name) => {
    await run("deploy", () => answers200());
    const before = served();
    await run("deploy", () => answers200());
    expect(writes).toEqual([]);

    // Deploy deletes the part last, so the new deployment still has it.
    await run("deploy", () => answers200(name));
    expect(served()).toEqual(before);
    const error = `still has ${PARTS[name]}, but the API doesn't`;
    await expect(run("deploy", () => answers200(name))).rejects.toThrow(error);

    await run("deploy", () => answers200(name, "2"));
    expect(served()).not.toEqual(before);
    await run("deploy", () => answers200(name, "2"));
    expect(writes).toEqual([]);
    await run("destroy", () => answers200(name, "2"));
    expect([...live.keys()]).toEqual([]);
  },
);

it("repairs a part of the code that someone else deleted", async () => {
  await run("deploy", () => answers200());
  for (const path of [...live.keys()]) {
    if (/\/(gateway|answer|fill)\//.test(path)) live.delete(path);
  }
  await run("deploy", () => answers200());
  expect(methods().sort()).toEqual([
    "putGatewayResponse",
    "putIntegrationResponse",
    "putMethodResponse",
  ]);
});

it("deletes a usage plan that has the stage", async () => {
  const declare = (planned: boolean) => () => {
    const api = new rest.APIGatewayRestApi("api", {
      config: { RestApiName: "shop" },
    });
    const RestApiId = api.outputRef("RestApiId");
    const release = rest.restApiDeployment("release", {
      restApiId: RestApiId,
      of: [],
    });
    const prod = new rest.APIGatewayStage("prod", {
      config: {
        RestApiId,
        StageName: "prod",
        DeploymentId: release.outputRef("DeploymentId"),
      },
    });
    if (!planned) return;
    new rest.APIGatewayUsagePlan("partners", {
      config: {
        UsagePlanName: "partners",
        ApiStages: [{ apiId: RestApiId, stage: prod.outputRef("StageName") }],
      },
    });
  };
  await run("deploy", declare(true));
  await run("deploy", declare(false));
  expect(methods()).toEqual(["updateUsagePlan", "deleteUsagePlan"]);

  await run("deploy", declare(true));
  await run("destroy", declare(true));
  expect(methods().slice(0, 2)).toEqual(["updateUsagePlan", "deleteUsagePlan"]);
  expect([...live.keys()]).toEqual([]);
});

it("needs every part of the API in the deployment", async () => {
  await expect(
    run("deploy", () => {
      const api = new rest.APIGatewayRestApi("api", {
        config: { RestApiName: "shop" },
      });
      const RestApiId = api.outputRef("RestApiId");
      new rest.APIGatewayModel("order", {
        config: {
          RestApiId,
          ModelName: "Order",
          ContentType: "application/json",
        },
      });
      rest.restApiDeployment("release", { restApiId: RestApiId, of: [] });
    }),
  ).rejects.toThrow(
    "The deployment release leaves out aws:api-gateway-model:order",
  );
  expect(writes).toEqual([]);
});

it("doesn't take over a stage, a method or an integration", async () => {
  await run("deploy", () => shop());
  // Another app gets an API that someone made by hand.
  for (const lost of ["createStage", "putMethod", "putIntegration"]) {
    runtime.close();
    rmSync(directory, { recursive: true });
    directory = mkdtempSync(join(tmpdir(), "rest-"));
    runtime = new NodeDurableRuntime({
      deployment: scope,
      databasePath: join(directory, "state.db"),
    });
    live.clear();
    let interrupted = false;
    afterWrite = (method) => {
      if (method !== lost || interrupted) return;
      interrupted = true;
      throw new AwsNetworkError({
        service: "api-gateway",
        call: lost,
        message: "The connection was lost.",
      } as never);
    };
    await expect(run("deploy", () => shop())).rejects.toThrow();
    const before = structuredClone([...live]);
    await expect(run("deploy", () => shop())).rejects.toThrow(
      "Refusing to take over an existing",
    );
    for (const [path, entry] of before) expect(live.get(path)).toEqual(entry);
  }
});
