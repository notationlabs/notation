import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { DevicesPostureRule } from "src/resources/devices";
import { fail, mockFetch, ok } from "../mock-api";

// Cloudflare resets what an update of a posture rule leaves out.

const scope = { app: "shop", stage: "dev" };
const config = { PostureRuleName: "disk", Type: "file" };

let runtime: NodeDurableRuntime;
let rule: Record<string, unknown> | undefined;
let refusal: string | undefined;
let executions: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  rule = undefined;
  refusal = undefined;
  executions = 0;
  mockFetch(({ method, body }) => {
    if (method === "PUT" && refusal) return fail(400, 1, refusal);
    if (method === "POST" || method === "PUT") {
      rule = {
        description: "",
        schedule: "5m",
        expiration: null,
        ...JSON.parse(body as string),
        id: "rule-1",
      };
    }
    return rule ? ok(rule) : fail(404, 1, "not found");
  });
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function deploy(settings: object) {
  const { resources } = await collectResourceGraph(
    () => {
      new DevicesPostureRule("rule", {
        config: { ...config, ...settings } as any,
      });
    },
    { scope },
  );
  await runHoldingDeployment({
    runtime,
    resources,
    registry: createResourceRegistry([DevicesPostureRule]),
    emit: () => {},
    executionId: `deploy-${++executions}`,
    workflowId: "deploy",
  });
}

it("keeps what someone set in the dashboard", async () => {
  await deploy({});
  Object.assign(rule!, { description: "theirs", schedule: "1h" });
  await deploy({ PostureRuleName: "disk-2" });
  expect(rule).toMatchObject({
    name: "disk-2",
    description: "theirs",
    schedule: "1h",
  });
});

it("removes what the config has removed", async () => {
  await deploy({ Description: "ours", Schedule: "1h" });
  await deploy({ PostureRuleName: "disk-2", Schedule: "1h" });
  expect(rule).toMatchObject({ description: "", schedule: "1h" });
});

it("names a refused setting without its value", async () => {
  await deploy({});
  rule!.description = "their private words";
  refusal = "bad description: their private words";
  const error: Error = await deploy({ PostureRuleName: "disk-2" }).then(
    () => expect.fail("The deploy should fail"),
    (error) => error,
  );
  expect(error.message).toContain("current value of Description, Schedule");
  expect(error.message).not.toContain("private words");
});
