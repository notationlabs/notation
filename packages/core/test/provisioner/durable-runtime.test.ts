import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { inspect } from "node:util";
import path from "node:path";
import * as durable from "@notation/reconciler/durable";
import * as remote from "@notation/durable/remote";
import { scrubSecretValues } from "@notation/utils";
import {
  ResourceOperationPendingError,
  StatelessSecret,
  resource,
} from "@notation/resource";
import { readOnlyToken, tokenSource } from "test/state-token";
import { SqliteRuntime, createSqliteDb } from "@notation/durable/sqlite/node";
import { createWorkflowRouter, workflow } from "@notation/durable";
import { describe, expect, it, vi } from "vitest";
import {
  NodeDurableRuntime,
  withRuntime,
} from "src/provisioner/durable-runtime";

vi.mock("@notation/durable/remote", { spy: true });

const testDeployment = (stage: string) => ({ app: "test", stage });

describe("NodeDurableRuntime", () => {
  it("does not fall back to SQLite when remote state is misconfigured", async () => {
    const deployment = {
      ...testDeployment("prod"),
      state: { url: "https://state.example.com", token: readOnlyToken(" ") },
    };
    vi.stubEnv("NOTATION_STATE_TOKEN", "unused-token");

    try {
      expect(() => new NodeDurableRuntime({ deployment })).toThrow(
        "NodeDurableRuntime.open",
      );
      await expect(
        NodeDurableRuntime.open({
          deployment: { ...deployment, state: false },
        }),
      ).rejects.toThrow("state: false");
      await expect(withRuntime({ deployment }, async () => {})).rejects.toThrow(
        "The state token must be a non-empty string",
      );
      await expect(
        withRuntime({ deployment, databasePath: ":memory:" }, async () => {}),
      ).rejects.toThrow("databasePath");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("does not write a token when opening or deploying an existing store", async () => {
    const Token = tokenSource("");
    const write = vi.fn(async () => {});
    const token = new StatelessSecret(new Token("state-token"), {
      config: { initialValue: () => "unused" },
      claim: vi.fn(),
      write,
    });
    const url = "https://state.example.com";
    const store = {
      name: "store",
      url,
      token,
      declare: vi.fn(() => ({
        url: token.outputRef("revision"),
        read: async () => ({ url, version: "v1", enabled: true }),
      })),
    };
    const deployment = { ...testDeployment("prod"), state: store };
    await expect(NodeDurableRuntime.open({ deployment })).rejects.toThrow(
      "non-empty string",
    );
    await expect(
      NodeDurableRuntime.deployStore(deployment, store, "deploy"),
    ).rejects.toThrow("non-empty string");
    expect(write).not.toHaveBeenCalled();
    expect(store.declare).toHaveBeenCalledExactlyOnceWith({ app: "test" });
  });

  it("does not print the store token when logging a deployment result", async () => {
    const value = "synthetic-coordinator-value";
    const Token = tokenSource(value);
    const token = new StatelessSecret(new Token("state-token"), {
      config: {},
      claim: vi.fn(),
      write: vi.fn(),
    });
    const url = "https://state.example.com";
    const store = {
      name: "store",
      url,
      token,
      declare: () => ({
        url: token.outputRef("revision"),
        read: async () => ({ url, version: "v1", enabled: true }),
      }),
    };
    const database = createSqliteDb({ path: ":memory:" });
    const connect = vi.spyOn(remote, "connectRemoteRuntime").mockResolvedValue(
      Object.assign(new SqliteRuntime(database), {
        wakes: { subscribe: () => () => {} },
        readStepRecords: async () => new Map(),
        closed: Promise.resolve(undefined),
        close: () => database.close(),
      }),
    );
    try {
      const result = await NodeDurableRuntime.deployStore(
        testDeployment("prod"),
        store,
        "deploy",
      );
      expect(connect).toHaveBeenCalledOnce();
      expect(inspect(result)).not.toContain(value);
      expect(result.getToken()).toBe(value);
    } finally {
      connect.mockRestore();
      database.close();
    }
  });

  it("uses the read-only token and stops retrying a remote connection on abort", async () => {
    const deployment = {
      ...testDeployment("prod"),
      state: {
        url: "https://state.example.com",
        token: readOnlyToken("test-coordinator-token"),
      },
    };
    const controller = new AbortController();
    const connect = vi
      .spyOn(remote, "connectRemoteRuntime")
      .mockImplementation(async () => {
        controller.abort();
        throw new Error("offline");
      });
    vi.stubEnv("NOTATION_STATE_TOKEN", "unused-token");

    try {
      const pending = withRuntime(
        { deployment, signal: controller.signal },
        async () => {},
      );
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(connect).toHaveBeenCalledExactlyOnceWith({
        url: "https://state.example.com/test%3Aprod/locked",
        token: "test-coordinator-token",
      });
      expect(scrubSecretValues("test-coordinator-token")).toBe("<hidden>");
    } finally {
      connect.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  const remoteDeployment = {
    ...testDeployment("prod"),
    state: {
      url: "https://state.example.com",
      token: readOnlyToken("test-coordinator-token"),
    },
  };

  function probe(lockedStatus: number) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const status = String(url).endsWith("/locked") ? lockedStatus : 426;
      return new Response(null, { status });
    });
  }

  it("cancels both pending version probes when the caller stops", async () => {
    const controller = new AbortController();
    const connect = vi
      .spyOn(remote, "connectRemoteRuntime")
      .mockRejectedValue(new Error("offline"));
    const signals: (AbortSignal | null | undefined)[] = [];
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((_, init) => {
        signals.push(init?.signal);
        if (signals.length === 2) controller.abort();
        const signal = init?.signal;
        return new Promise<Response>((_, reject) => {
          if (!signal || signal.aborted) return reject(signal?.reason);
          signal.addEventListener("abort", () => reject(signal.reason));
        });
      });
    try {
      await expect(
        NodeDurableRuntime.open(
          { deployment: remoteDeployment },
          controller.signal,
        ),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(signals.map((signal) => signal?.aborted)).toEqual([true, true]);
    } finally {
      fetch.mockRestore();
      connect.mockRestore();
    }
  });

  it.each([400, 426])(
    "refuses an old store that answers %i on the locked path",
    async (status) => {
      const connect = vi
        .spyOn(remote, "connectRemoteRuntime")
        .mockRejectedValue(new Error("refused"));
      const fetch = probe(status);
      try {
        await expect(
          NodeDurableRuntime.open({ deployment: remoteDeployment }),
        ).rejects.toThrow(/state store is too old.*store operator/);
        expect(connect).toHaveBeenCalledOnce();
      } finally {
        fetch.mockRestore();
        connect.mockRestore();
      }
    },
  );

  it.each([503, 429])(
    "retries the locked handshake when the version probe returns %i",
    async (status) => {
      const database = createSqliteDb({ path: ":memory:" });
      const store = Object.assign(new SqliteRuntime(database), {
        wakes: { subscribe: () => () => {} },
        readStepRecords: async () => new Map(),
        closed: Promise.resolve(undefined),
        close: () => database.close(),
      });
      const connect = vi
        .spyOn(remote, "connectRemoteRuntime")
        .mockRejectedValueOnce(new Error("temporarily unavailable"))
        .mockResolvedValueOnce(store);
      const fetch = probe(status);
      try {
        const runtime = await NodeDurableRuntime.open({
          deployment: remoteDeployment,
        });
        expect(runtime.storeClient).toBe(store.stores);
        expect(connect.mock.calls.map(([options]) => options.url)).toEqual([
          "https://state.example.com/test%3Aprod/locked",
          "https://state.example.com/test%3Aprod/locked",
        ]);
      } finally {
        fetch.mockRestore();
        connect.mockRestore();
        database.close();
      }
    },
  );

  it("stays resident across a provider delay and resumes the execution", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-runtime-"));
    const runtime = new NodeDurableRuntime({
      deployment: testDeployment("resident-wait"),
      databasePath: path.join(directory, "workflows.db"),
    });
    let attempts = 0;
    const PendingResource = resource({
      deletes: false,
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
      await expect(
        runtime.state.get("test:pending:pending"),
      ).resolves.toMatchObject({
        lastOperation: "create",
      });
    } finally {
      await lease.stop();
      runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 5_000);

  it("rejects an execution ID that already exists", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-existing-"));
    const databasePath = path.join(directory, "workflows.db");
    let runs = 0;
    const counted = workflow(async function* () {
      runs += 1;
      return "deployed";
    });
    const router = createWorkflowRouter({ deploy: counted, destroy: counted });
    const first = new NodeDurableRuntime({
      deployment: testDeployment("first-deployment"),
      databasePath,
    });

    try {
      await expect(
        first.run(router, {
          workflowId: "deploy",
          executionId: "existing-execution",
        }),
      ).resolves.toBe("deployed");
      for (const workflowId of ["deploy", "destroy"]) {
        await expect(
          first.run(router, { workflowId, executionId: "existing-execution" }),
        ).rejects.toMatchObject({
          code: "EXECUTION_ID_CONFLICT",
          message: expect.stringContaining(
            "Execution existing-execution already exists",
          ),
        });
      }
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
          executionId: "existing-execution",
        }),
      ).rejects.toThrow("Execution existing-execution already exists");
      expect(runs).toBe(1);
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
      ).rejects.toThrow("Execution due-execution already exists");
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

  it("rejects when a resumed execution does not repeat its recorded steps", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-diverged-"));
    let deliveries = 0;
    const deploy = workflow(async function* (step) {
      deliveries += 1;
      if (deliveries === 1) yield* step.run("only-once", () => null);
      yield* step.delay("wait", 50);
      yield* step.run("after", () => null);
    });
    const runtime = new NodeDurableRuntime({
      deployment: testDeployment("diverged"),
      databasePath: path.join(directory, "workflows.db"),
    });
    try {
      await expect(
        runtime.run(createWorkflowRouter({ deploy }), {
          workflowId: "deploy",
          executionId: "diverged",
        }),
      ).rejects.toThrow('did not reach recorded step "only-once"');
    } finally {
      runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("saves params with the execution and gives them to its delivery", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-params-"));
    const seen: unknown[] = [];
    const deploy = workflow(async function* (_step, event) {
      seen.push(event.params);
    });
    const runtime = new NodeDurableRuntime({
      deployment: testDeployment("params"),
      databasePath: path.join(directory, "workflows.db"),
    });
    try {
      await runtime.run(createWorkflowRouter({ deploy }), {
        workflowId: "deploy",
        executionId: "new",
        params: { overrides: { replace: [{ id: "a" }] } },
      });

      expect(seen).toEqual([
        { deploymentId: "test:params", overrides: { replace: [{ id: "a" }] } },
      ]);
      await expect(runtime.execution("new")).resolves.toMatchObject({
        params: { deploymentId: "test:params" },
      });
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
