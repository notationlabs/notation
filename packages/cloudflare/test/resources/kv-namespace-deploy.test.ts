import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { KVNamespace } from "src/resources/kv/kv-namespace";
import { fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over a
// namespace before it calls the resource's `create`.

const scope = { app: "shop", stage: "dev" };
const Title = "shop--dev--cache";

let directory: string;
let runtime: NodeDurableRuntime;
/** The titles of the fake account's namespaces, by ID. */
let namespaces: Map<string, string>;
let loseCreateReply: boolean;
let executions: number;

beforeEach(async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-kv-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: path.join(directory, "workflows.db"),
  });
  namespaces = new Map();
  loseCreateReply = false;
  executions = 0;

  mockFetch(({ method, url, body }) => {
    const id = new URL(url).pathname.split("/namespaces")[1]!.slice(1);
    if (!id && method === "GET") {
      return ok([...namespaces].map(([id, title]) => ({ id, title })));
    }
    if (!id && method === "POST") {
      const created = `ns-${namespaces.size + 1}`;
      const { title } = JSON.parse(body as string);
      namespaces.set(created, title);
      if (loseCreateReply) throw new TypeError("lost response");
      return ok({ id: created, title });
    }
    const title = namespaces.get(id);
    if (title === undefined) return fail(404, 10013, "namespace not found");
    if (method === "DELETE") namespaces.delete(id);
    return ok({ id, title });
  });
});

afterEach(async () => {
  await runtime.close();
  await rm(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(workflowId: "deploy" | "destroy") {
  const { resources } = await collectResourceGraph(
    () => {
      new KVNamespace("kv:cache", { config: { Title } });
    },
    { scope },
  );
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([KVNamespace]),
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

it("doesn't take over a namespace that it didn't create, and destroy keeps it", async () => {
  namespaces.set("theirs", Title);

  await expect(run("deploy")).rejects.toThrow(
    `already has a KV namespace titled "${Title}"`,
  );
  await run("destroy");

  expect([...namespaces]).toEqual([["theirs", Title]]);
});

it("records a namespace whose create lost its response, and destroys it", async () => {
  loseCreateReply = true;

  await run("deploy");
  await run("deploy");
  expect([...namespaces]).toEqual([["ns-1", Title]]);

  await run("destroy");
  expect(namespaces.size).toBe(0);
});
