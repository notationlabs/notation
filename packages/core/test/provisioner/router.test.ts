import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DurableStateBackend } from "@notation/reconciler/durable";
import { resource } from "@notation/resource";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NodeDurableRuntime } from "src/provisioner/durable-runtime";
import { createNotationRouter } from "src/provisioner/router";

const Thing = resource({ type: "test/router/thing", provider: "test" })
  .defineSchema({})
  .defineOperations({
    create: async () => undefined,
    delete: async () => undefined,
  });

let directory: string;
let runtime: NodeDurableRuntime;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "notation-router-"));
  runtime = new NodeDurableRuntime({
    deployment: { app: "shop", stage: "dev" },
    databasePath: path.join(directory, "workflows.db"),
  });
});

afterEach(async () => {
  runtime.close();
  await rm(directory, { recursive: true, force: true });
});

describe("createNotationRouter", () => {
  it("deploys and destroys with state from the host and options from the params", async () => {
    const router = createNotationRouter({
      resources: [new Thing("thing")],
      state: runtime.state,
    });

    await runtime.run(router, {
      workflowId: "deploy",
      executionId: "deploy-1",
      // An option that is set to undefined is not saved.
      params: { driftDetection: false, dryRun: undefined },
    });
    await expect(runtime.state.get("thing")).resolves.toMatchObject({
      lastOperation: "create",
    });
    const record = await runtime.execution("deploy-1");
    expect(record?.params).toEqual({
      driftDetection: false,
      deploymentId: "shop:dev",
    });

    await runtime.run(router, {
      workflowId: "destroy",
      executionId: "destroy-1",
    });
    await expect(runtime.state.get("thing")).resolves.toBeUndefined();
  });

  it("refuses an execution of another deployment than its state", async () => {
    const router = createNotationRouter({
      resources: [new Thing("thing")],
      state: new DurableStateBackend(
        // The store client is not reached: the check runs first.
        undefined as never,
        "shop:prod",
      ),
    });

    await expect(
      runtime.run(router, { workflowId: "deploy", executionId: "other" }),
    ).rejects.toThrow(
      "Execution belongs to deployment shop:dev, but the router's state belongs to shop:prod",
    );
  });

  it("refuses a state backend with an invalid deployment ID", () => {
    expect(() =>
      createNotationRouter({
        resources: [],
        state: new DurableStateBackend(undefined as never, "not-valid"),
      }),
    ).toThrow("Deployment ID not-valid is not valid");
  });
});
