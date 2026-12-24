import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { WorkersRoute } from "src/resources/workers-routing";
import { fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over a
// route before it calls the resource's `create`.

const scope = { app: "shop", stage: "dev" };
const Pattern = "example.com/api/*";

type Route = { id: string; pattern: string; script: string | null };

let directory: string;
let runtime: NodeDurableRuntime;
/** The routes of the fake zone, by ID. */
let routes: Map<string, Route>;
let executions: number;

beforeEach(async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-routes-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: path.join(directory, "workflows.db"),
  });
  routes = new Map();
  executions = 0;

  mockFetch(({ method, url, body }) => {
    const id = url.split("/workers/routes")[1]!.slice(1);
    if (!id && method === "GET") return ok([...routes.values()]);
    if (id && !routes.has(id)) {
      return method === "GET"
        ? fail(404, 10007, "This Worker does not exist on your account.")
        : fail(
            404,
            10009,
            "The route you are trying to access does not exist.",
          );
    }
    if (method === "POST" || method === "PUT") {
      const route = {
        id: id || `route-${routes.size + 1}`,
        script: null,
        ...JSON.parse(body as string),
      };
      routes.set(route.id, route);
      return ok(route);
    }
    const route = routes.get(id);
    if (method === "DELETE") routes.delete(id);
    return ok(route);
  });
});

afterEach(async () => {
  await runtime.close();
  await rm(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(workflowId: "deploy" | "destroy", config: object) {
  const { resources } = await collectResourceGraph(
    () => {
      new WorkersRoute("route:api", {
        config: { ZoneId: "zone", Pattern, ...config },
      });
    },
    { scope },
  );
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([WorkersRoute]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({ ...options, workflowId }));
}

it("creates a route, updates it in place and deletes it", async () => {
  await run("deploy", { Script: "one" });
  expect([...routes.values()]).toEqual([
    { id: "route-1", pattern: Pattern, script: "one" },
  ]);

  await run("deploy", { Script: "two" });
  expect([...routes.values()]).toEqual([
    { id: "route-1", pattern: Pattern, script: "two" },
  ]);

  await run("destroy", { Script: "two" });
  expect(routes.size).toBe(0);
});

it("doesn't take over a route that it didn't create", async () => {
  const theirs = { id: "theirs", pattern: Pattern, script: "their-worker" };
  routes.set(theirs.id, theirs);

  await expect(run("deploy", { Script: "mine" })).rejects.toThrow(
    "already has a route with the pattern example.com/api/*, which runs the Worker their-worker",
  );
  expect([...routes.values()]).toEqual([theirs]);

  await run("destroy", { Script: "mine" });
  expect([...routes.values()]).toEqual([theirs]);
});

it("removes a Worker that was added outside notation to a route without one", async () => {
  await run("deploy", {});
  routes.get("route-1")!.script = "added";

  await run("deploy", {});

  expect(routes.get("route-1")).toEqual({
    id: "route-1",
    pattern: Pattern,
    script: null,
  });
});
