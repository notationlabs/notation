import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as durable from "@notation/reconciler/durable";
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
  const Thing = resource({
    deletes: false,
    type: "test/workflows/thing",
    provider: "test",
  })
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
      expect(record).toHaveProperty("params", {
        dryRun: false,
        driftDetection: true,
        maxOperationAttempts: 30,
        concurrency: 10,
        deploymentId: "orders-app:prod",
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("deployApp's signal", () => {
  const holder = async (runtime: NodeDurableRuntime) => {
    const hold = runtime.storeClient.store(
      durable.deploymentHoldStore,
      runtime.deploymentId,
    );
    return durable.deploymentHolder((await hold.get()).state);
  };

  /**
   * A first resource whose first create waits until `finish` is called, and
   * a second resource that depends on it.
   */
  function defineBlocked(type: `test/workflows/${string}`) {
    const calls: string[] = [];
    let started!: () => void;
    const startedCreate = new Promise<void>((resolve) => (started = resolve));
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const Blocked = resource({ deletes: false, type, provider: "test" })
      .defineSchema({})
      .defineOperations({
        create: async () => {
          calls.push("create");
          if (calls.length === 1) {
            started();
            await finished;
          }
        },
        delete: async () => undefined,
      });
    const Next = resource({
      deletes: false,
      type: `${type}-next` as const,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => {
          calls.push("create next");
        },
        delete: async () => undefined,
      });
    const blocked = new Blocked("blocked");
    const next = new Next("next", { dependencies: { blocked } });
    return { resources: [blocked, next], calls, startedCreate, finish };
  }

  async function withDatabase(
    fn: (databasePath: string) => Promise<void>,
  ): Promise<void> {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-signal-"));
    try {
      await fn(path.join(directory, "workflows.db"));
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  it("releases the hold when it aborts, so a re-run starts without waiting", async () => {
    await withDatabase(async (databasePath) => {
      const { resources, calls, startedCreate, finish } = defineBlocked(
        "test/workflows/ctrl-c",
      );
      getResourceGraph.mockResolvedValue({ resources } as never);
      const first = new NodeDurableRuntime({ deployment, databasePath });
      const controller = new AbortController();
      const interrupted = deployApp({
        deployment,
        runtime: first,
        executionId: "first",
        emit: () => {},
        signal: controller.signal,
      });
      await startedCreate;

      const reason = new Error("interrupted");
      controller.abort(reason);
      await expect(interrupted).rejects.toBe(reason);
      await expect(holder(first)).resolves.toBeNull();

      // The lease lasts 60 seconds, so this test would time out if the second
      // run waited for it.
      await deployApp({
        deployment,
        executionId: "second",
        databasePath,
        emit: () => {},
      });
      expect(calls).toEqual(["create", "create", "create next"]);

      finish();
      await vi.waitFor(() => first.close());
      expect(calls).toEqual(["create", "create", "create next"]);
    });
  });

  it("fails the aborted run at its next cloud operation", async () => {
    await withDatabase(async (databasePath) => {
      const { resources, calls, startedCreate, finish } = defineBlocked(
        "test/workflows/ctrl-c-next",
      );
      getResourceGraph.mockResolvedValue({ resources } as never);
      const runtime = new NodeDurableRuntime({ deployment, databasePath });
      const controller = new AbortController();
      const interrupted = deployApp({
        deployment,
        runtime,
        executionId: "first",
        emit: () => {},
        signal: controller.signal,
      });
      await startedCreate;
      controller.abort(new Error("interrupted"));
      await expect(interrupted).rejects.toThrow("interrupted");

      // The create returns after the release, and the run goes on.
      finish();
      await vi.waitFor(() => runtime.close());

      const reader = new NodeDurableRuntime({ deployment, databasePath });
      const record = await reader.execution("first");
      await expect(holder(reader)).resolves.toBeNull();
      reader.close();
      expect(record).toMatchObject({
        outcome: {
          status: "failed",
          error: { name: "DeploymentHoldLostError" },
        },
      });
      expect(calls).toEqual(["create"]);
    });
  });

  it("leaves the hold with the other execution when it aborts while the run waits for the hold", async () => {
    await withDatabase(async (databasePath) => {
      const { resources, startedCreate, finish } = defineBlocked(
        "test/workflows/ctrl-c-waiting",
      );
      getResourceGraph.mockResolvedValue({ resources } as never);
      const holding = deployApp({
        deployment,
        executionId: "holding",
        databasePath,
        emit: () => {},
      });
      await startedCreate;

      const waiting = new NodeDurableRuntime({ deployment, databasePath });
      const controller = new AbortController();
      let announce!: () => void;
      const announced = new Promise<void>((resolve) => (announce = resolve));
      const interrupted = deployApp({
        deployment,
        runtime: waiting,
        executionId: "waiting",
        emit: (event) => {
          if (event.event === "reconciler.hold.waiting") announce();
        },
        signal: controller.signal,
      });
      await announced;

      controller.abort(new Error("interrupted"));
      await expect(interrupted).rejects.toThrow("interrupted");
      await expect(holder(waiting)).resolves.toMatchObject({
        executionId: "holding",
      });

      // The runtime goes on running the aborted execution. Once the hold is
      // free, the execution fails instead of taking it.
      finish();
      await holding;
      await vi.waitFor(() => waiting.close());

      const reader = new NodeDurableRuntime({ deployment, databasePath });
      const record = await reader.execution("waiting");
      reader.close();
      expect(record).toMatchObject({
        outcome: {
          status: "failed",
          error: { name: "DeploymentHoldLostError" },
        },
      });
    });
  });

  it("rejects without running when the signal has already aborted", async () => {
    getResourceGraph.mockResolvedValue({ resources: [] } as never);
    const controller = new AbortController();
    controller.abort(new Error("interrupted"));

    await expect(
      destroyApp({
        deployment,
        executionId: "e",
        signal: controller.signal,
      }),
    ).rejects.toThrow("interrupted");
  });
});

it("changes nothing if the signal aborts as the run reports its start", async () => {
  const calls: string[] = [];
  const Thing = resource({
    type: "test/workflows/thing",
    provider: "test",
    deletes: "rows",
  })
    .defineSchema({})
    .defineOperations({
      create: async () => undefined,
      delete: async () => {
        calls.push("delete");
      },
    });
  getResourceGraph.mockResolvedValue({
    resources: [new Thing("thing")],
  } as never);
  const runtime = new NodeDurableRuntime({
    deployment,
    databasePath: ":memory:",
  });
  try {
    await deployApp({
      deployment,
      runtime,
      executionId: "create",
      emit: () => {},
    });
    const controller = new AbortController();
    const reason = new Error("interrupted");
    await expect(
      destroyApp({
        deployment,
        runtime,
        executionId: "stop",
        approval: "all",
        signal: controller.signal,
        emit: (event) => {
          if (event.event === "reconciler.run.started") {
            controller.abort(reason);
          }
        },
      }),
    ).rejects.toBe(reason);
    expect(calls).toEqual([]);
  } finally {
    runtime.close();
  }
});
