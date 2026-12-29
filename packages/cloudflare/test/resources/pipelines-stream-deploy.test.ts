import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { PipelinesStream } from "src/resources/pipelines";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over,
// update or replace a stream outside the operations.

type Config = ConstructorParameters<typeof PipelinesStream>[1]["config"];

type Stream = {
  id: string;
  name: string;
  http: {
    enabled: boolean;
    authentication: boolean;
    cors: { origins?: string[] };
  };
  worker_binding: { enabled: boolean };
};

const scope = { app: "shop", stage: "dev" };
const StreamName = "shop_dev_orders";

let runtime: NodeDurableRuntime;
/** The streams of the fake account, by ID. */
let streams: Map<string, Stream>;
let nextId: number;
let loseCreateReply: boolean;
let executions: number;

const newStream = (id: string, body: any): Stream => ({
  id,
  name: body.name,
  http: { cors: {}, ...body.http },
  worker_binding: body.worker_binding,
});

const answer = (stream: Stream) =>
  ok({
    ...stream,
    ...(stream.http.enabled && {
      endpoint: `https://${stream.id}.ingest.cloudflare.com`,
    }),
  });

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  streams = new Map();
  nextId = 0;
  loseCreateReply = false;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) => {
    const json = body ? JSON.parse(body as string) : undefined;
    const id = new URL(url).pathname.split("/streams/")[1];
    if (!id && method === "GET") return ok([...streams.values()]);
    if (!id) {
      const stream = newStream(`id-${++nextId}`, json);
      streams.set(stream.id, stream);
      if (loseCreateReply) {
        loseCreateReply = false;
        throw new TypeError("lost response");
      }
      return answer(stream);
    }
    if (method === "DELETE") {
      streams.delete(id);
      return ok({});
    }
    const stream = streams.get(id);
    if (!stream) return fail(404, 1016, "Stream does not exist");
    if (method === "PATCH") {
      Object.assign(stream, newStream(id, { name: stream.name, ...json }));
    }
    return answer(stream);
  });
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(
  workflowId: "deploy" | "destroy",
  config: Partial<Config> = {},
) {
  const { resources } = await collectResourceGraph(
    () => {
      new PipelinesStream("stream:orders", {
        config: { StreamName, ...config },
      });
    },
    { scope },
  );
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([PipelinesStream]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({
        ...options,
        workflowId,
        params: { approval: "all" },
      }));
}

const writes = () =>
  calls.map(({ method }) => method).filter((method) => method !== "GET");

const only = () => {
  expect(streams.size).toBe(1);
  return [...streams.values()][0]!;
};

it("doesn't take over a stream that it didn't create, and destroy keeps it", async () => {
  streams.set(
    "theirs",
    newStream("theirs", {
      name: StreamName,
      http: { enabled: true, authentication: false },
      worker_binding: { enabled: true },
    }),
  );

  await expect(run("deploy")).rejects.toThrow(
    `already has a stream named ${StreamName}`,
  );
  await run("destroy");

  expect(only().id).toBe("theirs");
  expect(writes()).toEqual([]);
});

it("records a stream whose create lost its response, and destroys it", async () => {
  loseCreateReply = true;

  await run("deploy");
  await run("deploy");
  expect(writes()).toEqual(["POST"]);

  await run("destroy");
  expect(streams.size).toBe(0);
});

it("changes nothing when the config sets the defaults", async () => {
  await run("deploy");
  await run("deploy", {
    Jurisdiction: "default",
    Schema: { fields: [{ name: "value", type: "json", required: true }] },
    HttpEnabled: true,
    HttpAuthentication: false,
    CorsOrigins: [],
    WorkerBindingEnabled: true,
  });

  expect(writes()).toEqual(["POST"]);
});

it("updates the settings in place, and resets those that are removed from the config", async () => {
  await run("deploy", {
    HttpAuthentication: true,
    CorsOrigins: ["https://a.example.com", "https://b.example.com"],
  });
  await run("deploy", { CorsOrigins: ["https://b.example.com"] });
  expect(only().http).toEqual({
    enabled: true,
    authentication: false,
    cors: { origins: ["https://b.example.com"] },
  });

  await run("deploy", { HttpEnabled: false });
  await run("deploy", { HttpEnabled: false });
  expect(only()).toMatchObject({
    id: "id-1",
    http: { enabled: false, authentication: false, cors: {} },
  });
  expect(writes()).toEqual(["POST", "PATCH", "PATCH"]);
});

it("sets back what changed outside notation", async () => {
  await run("deploy", { CorsOrigins: ["*"] });
  only().http = { enabled: false, authentication: false, cors: {} };
  only().worker_binding = { enabled: false };

  await run("deploy", { CorsOrigins: ["*"] });

  expect(only()).toMatchObject({
    http: { enabled: true, authentication: false, cors: { origins: ["*"] } },
    worker_binding: { enabled: true },
  });
  expect(writes()).toEqual(["POST", "PATCH"]);
});

it("doesn't replace the stream when its name changes in the config", async () => {
  await run("deploy");

  await expect(
    run("deploy", { StreamName: "shop_dev_payments" }),
  ).rejects.toThrow("Cloudflare can't change the name");

  expect(writes()).toEqual(["POST"]);
});
