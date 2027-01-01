import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { InfrastructureTarget } from "src/resources/infrastructure-targets";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because a new TargetType deletes the target
// before the resource's `create` could report a mistake.

const scope = { app: "shop", stage: "dev" };
const Ip = { ipv4: { ip_addr: "10.0.0.7", virtual_network_id: "net" } };
const ipTarget = { Hostname: "db-1", Ip };
const hostnameTarget = { Hostname: "db_1.internal", TargetType: "hostname" };

let runtime: NodeDurableRuntime;
/** The targets of the fake account, by ID. */
let targets: Map<string, object>;
let created: number;
let executions: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  targets = new Map();
  created = 0;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) => {
    const id = url.split("/infrastructure/targets")[1]!.slice(1);
    if (method === "POST") {
      const target = {
        id: `target-${++created}`,
        ...JSON.parse(body as string),
      };
      targets.set(target.id, target);
      return ok(target);
    }
    const target = targets.get(id);
    if (!target) return fail(404, 1, "not found");
    if (method === "DELETE") targets.delete(id);
    return ok(target);
  });
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function deploy(config: object) {
  const { resources } = await collectResourceGraph(
    () => {
      new InfrastructureTarget("target:db", { config: config as any });
    },
    { scope },
  );
  await runHoldingDeployment({
    runtime,
    resources,
    registry: createResourceRegistry([InfrastructureTarget]),
    emit: () => {},
    executionId: `deploy-${++executions}`,
    workflowId: "deploy",
  });
}

const writes = () =>
  calls.map(({ method }) => method).filter((method) => method !== "GET");

it("replaces a target when its type changes", async () => {
  await deploy(ipTarget);
  await deploy(hostnameTarget);

  expect(writes()).toEqual(["POST", "DELETE", "POST"]);
  expect([...targets.keys()]).toEqual(["target-2"]);
});

it.each([
  [
    "a hostname target that still has Ip",
    ipTarget,
    { ...ipTarget, TargetType: "hostname" },
    "can't have Ip",
  ],
  ["an IP target without Ip", hostnameTarget, { Hostname: "db-1" }, "needs Ip"],
  [
    "an IP target with an underscore in its label",
    hostnameTarget,
    { ...hostnameTarget, TargetType: "ip", Ip },
    "can't have an underscore",
  ],
])(
  "keeps the target when it changes to %s",
  async (_, before, after, error) => {
    await deploy(before);
    await expect(deploy(after)).rejects.toThrow(error);

    expect(writes()).toEqual(["POST"]);
    expect([...targets.keys()]).toEqual(["target-1"]);
  },
);
