import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DurableStateBackend,
  keepDeploymentHold,
  type DeploymentHoldLease,
} from "@notation/reconciler/durable";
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

// A lease that no workflow reaches, for a router that fails before the hold.
function unusedLease(deploymentId: string): DeploymentHoldLease {
  return { deploymentId, executionId: "unused" } as DeploymentHoldLease;
}

async function runWithLease(
  resources: InstanceType<typeof Thing>[],
  opts: Parameters<NodeDurableRuntime["run"]>[1],
) {
  const lease = keepDeploymentHold({
    storeClient: runtime.storeClient,
    deploymentId: runtime.deploymentId,
    executionId: opts.executionId,
  });
  try {
    const router = createNotationRouter({
      resources,
      state: runtime.state,
      lease,
    });
    return await runtime.run(router, opts);
  } finally {
    await lease.stop();
  }
}

afterEach(async () => {
  runtime.close();
  await rm(directory, { recursive: true, force: true });
});

describe("createNotationRouter", () => {
  it("deploys and destroys with state from the host and options from the params", async () => {
    await runWithLease([new Thing("thing")], {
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

    await runWithLease([new Thing("thing")], {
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
      lease: unusedLease("shop:prod"),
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
        lease: unusedLease("not-valid"),
      }),
    ).toThrow("Deployment ID not-valid is not valid");
  });

  it("refuses a lease on another deployment than its state", async () => {
    const lease = keepDeploymentHold({
      storeClient: runtime.storeClient,
      deploymentId: "shop:prod",
      executionId: "deploy-1",
    });
    try {
      const router = createNotationRouter({
        resources: [new Thing("thing")],
        state: runtime.state,
        lease,
      });
      await expect(
        runtime.run(router, { workflowId: "deploy", executionId: "deploy-1" }),
      ).rejects.toThrow(
        "The lease belongs to execution deploy-1 of shop:prod, not execution deploy-1 of shop:dev",
      );
      await expect(runtime.state.get("thing")).resolves.toBeUndefined();
    } finally {
      await lease.stop();
    }
  });
});
