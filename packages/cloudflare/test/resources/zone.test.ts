import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { Zone } from "src/resources/zones";
import { calls, fail, mockFetch, ok } from "../mock-api";

// Zone is untested against Cloudflare. These tests check only that deploy
// doesn't take over or delete a live domain.

const scope = { app: "shop", stage: "dev" };
const ZoneName = "example.com";

let runtime: NodeDurableRuntime;
let live: any;
let answer: object;
let executions: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  live = undefined;
  answer = {};
  executions = 0;
  calls.length = 0;
  mockFetch(({ method, url, body }) => {
    if (method === "GET" && url.includes("?")) {
      const result = live ? [live] : [];
      return Response.json({
        success: true,
        errors: [],
        result,
        result_info: { page: 1, per_page: 20, total_pages: 1 },
      });
    }
    if (method === "POST") {
      live = {
        id: "new",
        type: "full",
        paused: false,
        status: "pending",
        name_servers: ["a.ns.cloudflare.com"],
        original_name_servers: null,
        created_on: new Date().toISOString(),
        ...JSON.parse(body as string),
        ...answer,
      };
      return ok(live);
    }
    if (!live) return fail(403, 9109, "Invalid zone identifier");
    if (method === "PATCH") Object.assign(live, JSON.parse(body as string));
    if (method === "DELETE") live = undefined;
    return ok(live ?? { id: "new" });
  });
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(
  config: object | undefined,
  workflowId: "deploy" | "destroy" = "deploy",
) {
  const { resources } = await collectResourceGraph(
    () => {
      if (config) new Zone("zone", { config: { ZoneName, ...config } });
    },
    { scope },
  );
  await runHoldingDeployment({
    runtime,
    resources,
    registry: createResourceRegistry([Zone]),
    emit: () => {},
    executionId: `run-${++executions}`,
    workflowId: workflowId as "deploy",
    params: { approval: "all" },
  });
}

const sent = (method: string) =>
  calls
    .filter((call) => call.method === method)
    .map(({ body }) => (body ? JSON.parse(body as string) : undefined));

it("doesn't take over a zone that exists", async () => {
  live = { id: "theirs", name: ZoneName };
  await expect(run({})).rejects.toThrow("(theirs) exists already");
  expect(sent("POST")).toEqual([]);
});

it("doesn't take over an old zone that the create returns", async () => {
  answer = { id: "theirs", created_on: "2020-01-01T00:00:00Z" };
  await expect(run({})).rejects.toThrow("(theirs) exists already");
  await run({ AllowDelete: true }, "destroy");
  expect(live.id).toBe("theirs");
});

it("changes one member in each request", async () => {
  await run({});
  await run({ Paused: true, VanityNameServers: ["ns1.example.com"] });
  expect(sent("PATCH")).toEqual([
    { vanity_name_servers: ["ns1.example.com"] },
    { paused: true },
  ]);
});

it("refuses to change the type", async () => {
  await run({});
  await expect(run({ Type: "partial" })).rejects.toThrow("has the type full");
  expect(sent("PATCH")).toEqual([]);
});

it("deletes the zone only after a deploy with AllowDelete", async () => {
  await run({});
  await expect(run({}, "destroy")).rejects.toThrow("AllowDelete: true");
  await expect(run(undefined)).rejects.toThrow("AllowDelete: true");
  expect(sent("DELETE")).toHaveLength(0);

  await run({ AllowDelete: true });
  await run({ AllowDelete: true }, "destroy");
  expect(live).toBeUndefined();
});

it("refuses to replace the zone for another name", async () => {
  await run({ AllowDelete: true });
  await expect(
    run({ AllowDelete: true, ZoneName: "example.org" }),
  ).rejects.toThrow();
  expect(live.name).toBe(ZoneName);
});
