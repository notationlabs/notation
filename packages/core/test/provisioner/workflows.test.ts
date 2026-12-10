import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { resource } from "@notation/resource";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NodeDurableRuntime } from "src/provisioner/durable-runtime";
import {
  deployApp,
  destroyApp,
  formatOverrides,
  planApp,
} from "src/provisioner";

const { getResourceGraph } = vi.hoisted(() => ({
  getResourceGraph: vi.fn(async (..._args: unknown[]) => {
    throw new Error("stop after evaluation");
  }),
}));

vi.mock("src/orchestrator/graph", () => ({ getResourceGraph }));

const deployment = {
  app: "orders-app",
  stage: "prod",
  entryPoint: "/project/infra/orders.ts",
  files: {},
};

beforeEach(() => {
  getResourceGraph.mockReset();
});

it.each([
  ["deployApp", () => deployApp({ deployment, executionId: "e" })],
  ["planApp", () => planApp({ deployment })],
  ["destroyApp", () => destroyApp({ deployment, executionId: "e" })],
])("%s evaluates infra with the deployment's app and stage", async (_, run) => {
  await expect(run()).rejects.toThrow("stop after evaluation");
  expect(getResourceGraph.mock.calls[0]?.slice(0, 2)).toEqual([
    deployment.entryPoint,
    { app: "orders-app", stage: "prod" },
  ]);
});

it("destroyApp evaluates infra without declaration checks", async () => {
  await expect(destroyApp({ deployment, executionId: "e" })).rejects.toThrow(
    "stop after evaluation",
  );
  expect(getResourceGraph.mock.calls[0]?.[2]).toEqual({
    declarationChecks: false,
  });
});

describe("deployApp run options", () => {
  const Thing = resource({ type: "test/workflows/thing", provider: "test" })
    .defineSchema({})
    .defineOperations({
      create: async () => undefined,
      delete: async () => undefined,
    });

  it("saves the default options with the execution", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-options-"));
    const databasePath = path.join(directory, "workflows.db");
    getResourceGraph.mockResolvedValue({
      resources: [new Thing("thing")],
    } as never);
    const deploy = (options: { driftDetection?: boolean; dryRun?: boolean }) =>
      deployApp({
        deployment,
        executionId: "e",
        databasePath,
        emit: () => {},
        ...options,
      });

    try {
      await deploy({});
      const runtime = new NodeDurableRuntime({ deployment, databasePath });
      const record = await runtime.execution("e");
      runtime.close();
      expect(record?.params).toEqual({
        dryRun: false,
        driftDetection: true,
        maxOperationAttempts: 30,
        deploymentId: "orders-app:prod",
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
