import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { ArtifactsNamespace } from "src/resources/artifacts";
import { fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over a
// namespace outside the resource's `create`.

const scope = { app: "shop", stage: "dev" };
const Namespace = "shop--dev--agents";

let directory: string;
let runtime: NodeDurableRuntime;
/** The jurisdictions of the fake account's namespaces, by name. */
let namespaces: Map<string, string>;
let loseCreateReply: boolean;
let creates: number;
let executions: number;

beforeEach(async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-artifacts-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: path.join(directory, "workflows.db"),
  });
  namespaces = new Map();
  loseCreateReply = false;
  creates = 0;
  executions = 0;

  // As at Cloudflare, names are unique ignoring case, and a read or a delete
  // needs the stored case.
  mockFetch(({ method, url, body }) => {
    if (method === "POST") {
      const { namespace, jurisdiction } = JSON.parse(body as string);
      const taken = [...namespaces.keys()].some(
        (name) => name.toLowerCase() === namespace.toLowerCase(),
      );
      if (taken) return fail(409, 10201, "Namespace already exists");
      creates++;
      namespaces.set(namespace, jurisdiction);
      if (loseCreateReply) throw new TypeError("lost response");
      return ok({ namespace, jurisdiction });
    }
    const name = new URL(url).pathname.split("/namespaces/")[1]!;
    const jurisdiction = namespaces.get(name);
    if (!jurisdiction) return fail(404, 10200, "Namespace not found");
    if (method === "DELETE") {
      namespaces.delete(name);
      return new Response(null, { status: 204 });
    }
    return ok({ namespace: name, jurisdiction });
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
      new ArtifactsNamespace("namespace:agents", {
        config: { Namespace, Jurisdiction: "eu" },
      });
    },
    { scope },
  );
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([ArtifactsNamespace]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({ ...options, workflowId }));
}

it.each([Namespace, "Shop--Dev--Agents"])(
  "doesn't take over the existing namespace %s",
  async (existing) => {
    namespaces.set(existing, "unrestricted");

    await expect(run("deploy")).rejects.toThrow(
      `An Artifacts namespace named ${Namespace} already exists`,
    );

    expect([...namespaces]).toEqual([[existing, "unrestricted"]]);
  },
);

it("records a namespace whose create lost its response, and destroys it", async () => {
  loseCreateReply = true;

  await run("deploy");
  await run("deploy");
  expect([...namespaces]).toEqual([[Namespace, "eu"]]);
  expect(creates).toBe(1);

  await run("destroy");
  expect(namespaces.size).toBe(0);
});

it("keeps a namespace that was created again outside notation in another jurisdiction", async () => {
  await run("deploy");
  namespaces.set(Namespace, "unrestricted");

  await run("deploy");

  expect([...namespaces]).toEqual([[Namespace, "unrestricted"]]);
  expect(creates).toBe(1);
});
