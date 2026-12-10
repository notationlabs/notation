import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as durable from "@notation/reconciler/durable";
import { ResourceOperationPendingError, resource } from "@notation/resource";
import { SqliteRuntime, createSqliteDb } from "@notation/durable/sqlite/node";
import { createWorkflowRouter, workflow } from "@notation/durable";
import { describe, expect, it, vi } from "vitest";
import {
  NodeDurableRuntime,
  withRuntime,
} from "src/provisioner/durable-runtime";

const testDeployment = (stage: string) => ({ app: "test", stage });

describe("NodeDurableRuntime", () => {
  it("stays resident across a provider delay and resumes the execution", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-runtime-"));
    const runtime = new NodeDurableRuntime({
      deployment: testDeployment("resident-wait"),
      databasePath: path.join(directory, "workflows.db"),
    });
    let attempts = 0;
    const PendingResource = resource({
      type: "test/runtime/pending",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => {
          attempts += 1;
          if (attempts === 1) {
            throw new ResourceOperationPendingError("provider is not ready", {
              retryAfterMs: 10,
            });
          }
        },
        delete: async () => undefined,
      });
    const resources = [new PendingResource("pending")];
    const lease = durable.keepDeploymentHold({
      storeClient: runtime.storeClient,
      deploymentId: runtime.deploymentId,
      executionId: "resident-execution",
    });
    const deploy = workflow(async function* (step, event) {
      yield* durable.deploy(step, {
        executionId: event.executionId,
        resources,
        state: runtime.state,
        lease,
        driftDetection: false,
        maxOperationAttempts: 3,
        app: "test",
        stage: "test",
      });
    });

    try {
      await runtime.run(createWorkflowRouter({ deploy }), {
        workflowId: "deploy",
        executionId: "resident-execution",
      });
      expect(attempts).toBe(2);
      await expect(runtime.state.get("pending")).resolves.toMatchObject({
        lastOperation: "create",
      });
    } finally {
      await lease.stop();
      runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 5_000);

  it("binds an execution ID to its deployment and workflow", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-binding-"));
    const databasePath = path.join(directory, "workflows.db");
    const completed = workflow(async function* () {});
    const router = createWorkflowRouter({
      deploy: completed,
      destroy: completed,
    });
    const first = new NodeDurableRuntime({
      deployment: testDeployment("first-deployment"),
      databasePath,
    });

    try {
      await first.run(router, {
        workflowId: "deploy",
        executionId: "bound-execution",
      });
      await expect(first.execution("bound-execution")).resolves.toMatchObject({
        workflowId: "deploy",
        params: { deploymentId: "test:first-deployment" },
        status: "completed",
      });
      await expect(
        first.run(router, {
          workflowId: "destroy",
          executionId: "bound-execution",
        }),
      ).rejects.toThrow(
        "bound to deployment test:first-deployment workflow deploy",
      );
    } finally {
      first.close();
    }

    const second = new NodeDurableRuntime({
      deployment: testDeployment("second-deployment"),
      databasePath,
    });
    try {
      await expect(
        second.run(router, {
          workflowId: "deploy",
          executionId: "bound-execution",
        }),
      ).rejects.toThrow(
        "bound to deployment test:first-deployment workflow deploy",
      );
    } finally {
      second.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not deliver a due execution that is bound to another deployment", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-due-"));
    const databasePath = path.join(directory, "workflows.db");
    const database = createSqliteDb({ path: databasePath });
    await new SqliteRuntime(database).executions.admit({
      executionId: "due-execution",
      workflowId: "deploy",
      params: { deploymentId: "test:first-deployment" },
      context: new Map(),
    });
    database.close();

    const delivered: string[] = [];
    const deploy = workflow(async function* (_step, event) {
      delivered.push(event.executionId);
    });
    const runtime = new NodeDurableRuntime({
      deployment: testDeployment("second-deployment"),
      databasePath,
    });
    try {
      await expect(
        runtime.run(createWorkflowRouter({ deploy }), {
          workflowId: "deploy",
          executionId: "due-execution",
        }),
      ).rejects.toThrow(
        "bound to deployment test:first-deployment workflow deploy",
      );
      expect(delivered).toEqual([]);
      await expect(runtime.execution("due-execution")).resolves.toMatchObject({
        status: "admitted",
      });
    } finally {
      runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("does not deliver another execution that is ready to run", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-filter-"));
    const databasePath = path.join(directory, "workflows.db");
    const database = createSqliteDb({ path: databasePath });
    await new SqliteRuntime(database).executions.admit({
      executionId: "unrelated-execution",
      workflowId: "deploy",
      params: { deploymentId: "test:filter-test" },
      context: new Map(),
    });
    database.close();

    const delivered: string[] = [];
    const deploy = workflow(async function* (_step, event) {
      delivered.push(event.executionId);
    });
    const runtime = new NodeDurableRuntime({
      deployment: testDeployment("filter-test"),
      databasePath,
    });
    try {
      await runtime.run(createWorkflowRouter({ deploy }), {
        workflowId: "deploy",
        executionId: "current-execution",
      });
      expect(delivered).toEqual(["current-execution"]);
      await expect(
        runtime.execution("unrelated-execution"),
      ).resolves.toMatchObject({ status: "admitted" });
    } finally {
      runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rethrows the recorded error when a failed execution is run again", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-failed-"));
    let runs = 0;
    const deploy = workflow(async function* () {
      runs += 1;
      throw new Error("provider rejected the change");
    });
    const router = createWorkflowRouter({ deploy });
    const runtime = new NodeDurableRuntime({
      deployment: testDeployment("failed-test"),
      databasePath: path.join(directory, "workflows.db"),
    });
    try {
      await expect(
        runtime.run(router, {
          workflowId: "deploy",
          executionId: "failed-execution",
        }),
      ).rejects.toThrow("provider rejected the change");

      const again = runtime.run(router, {
        workflowId: "deploy",
        executionId: "failed-execution",
      });
      await expect(again).rejects.toThrow("cannot run again");
      await expect(again).rejects.toMatchObject({
        cause: { message: "provider rejected the change" },
      });
      expect(runs).toBe(1);
    } finally {
      runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("returns when a completed execution is run again", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-done-"));
    let runs = 0;
    const deploy = workflow(async function* () {
      runs += 1;
      return "deployed";
    });
    const router = createWorkflowRouter({ deploy });
    const runtime = new NodeDurableRuntime({
      deployment: testDeployment("completed-test"),
      databasePath: path.join(directory, "workflows.db"),
    });
    try {
      const run = () =>
        runtime.run(router, {
          workflowId: "deploy",
          executionId: "completed-execution",
        });
      await expect(run()).resolves.toBe("deployed");
      await expect(run()).resolves.toBe("deployed");
      expect(runs).toBe(1);
    } finally {
      runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("saves params with a new execution, and runs an existing execution with its saved params", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-params-"));
    const databasePath = path.join(directory, "workflows.db");
    const seen: unknown[] = [];
    const deploy = workflow(async function* (_step, event) {
      seen.push(event.params);
    });
    const router = createWorkflowRouter({ deploy });
    const database = createSqliteDb({ path: databasePath });
    // An execution that an earlier process admitted and did not run.
    await new SqliteRuntime(database).executions.admit({
      executionId: "started",
      workflowId: "deploy",
      params: { deploymentId: "test:params", overrides: { replace: [] } },
      context: new Map(),
    });
    database.close();
    const runtime = new NodeDurableRuntime({
      deployment: testDeployment("params"),
      databasePath,
    });
    try {
      await runtime.run(router, {
        workflowId: "deploy",
        executionId: "new",
        params: { overrides: { replace: [{ id: "a" }] } },
      });
      await runtime.run(router, {
        workflowId: "deploy",
        executionId: "started",
        params: { overrides: { replace: [{ id: "b" }] } },
      });

      expect(seen).toEqual([
        { deploymentId: "test:params", overrides: { replace: [{ id: "a" }] } },
        { deploymentId: "test:params", overrides: { replace: [] } },
      ]);
    } finally {
      runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keys the deployment by app and stage", () => {
    const runtime = new NodeDurableRuntime({
      deployment: { app: "orders-app", stage: "prod" },
      databasePath: ":memory:",
    });
    try {
      expect(runtime.deploymentId).toBe("orders-app:prod");
      expect(runtime.state.deploymentId).toBe("orders-app:prod");
    } finally {
      runtime.close();
    }
  });
});

describe("withRuntime", () => {
  const orders = { app: "orders-app", stage: "prod" };

  it("requires a runtime or a deployment", async () => {
    const fn = vi.fn(async () => undefined);

    await expect(withRuntime({}, fn)).rejects.toThrow(
      "Pass either runtime or deployment",
    );
    expect(fn).not.toHaveBeenCalled();
  });

  it("rejects a runtime that belongs to another deployment", async () => {
    const runtime = new NodeDurableRuntime({
      deployment: orders,
      databasePath: ":memory:",
    });
    const fn = vi.fn(async () => undefined);
    try {
      await expect(
        withRuntime(
          { runtime, deployment: { ...orders, stage: "staging" } },
          fn,
        ),
      ).rejects.toThrow(
        "The runtime belongs to deployment orders-app:prod, not orders-app:staging",
      );
      expect(fn).not.toHaveBeenCalled();
    } finally {
      runtime.close();
    }
  });

  it("uses a runtime of the same deployment and leaves it open", async () => {
    const runtime = new NodeDurableRuntime({
      deployment: orders,
      databasePath: ":memory:",
    });

    await expect(
      withRuntime({ runtime, deployment: { ...orders } }, async (used) => {
        expect(used).toBe(runtime);
        return "done";
      }),
    ).resolves.toBe("done");
    // Closing a closed database throws, so this shows withRuntime left it open.
    expect(() => runtime.close()).not.toThrow();
  });
});
