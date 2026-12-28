import {
  deploymentHoldStore,
  resourceStateStore,
} from "@notation/reconciler/durable";
import { resource, type BaseResource } from "@notation/resource";
import { expect, it } from "vitest";
import { string } from "valibot";
import {
  ApprovalRequiredError,
  deployApp,
  destroyApp,
  reviewApp,
  NodeDurableRuntime,
  parseReplaceTarget,
  type ReconcilerEvent,
} from "src/provisioner";

const deployment = { app: "shop", stage: "dev", entryPoint: "", files: {} };
function setup(replaceCreatesFirst = false) {
  const runtime = new NodeDurableRuntime({
    deployment,
    databasePath: ":memory:",
  });
  const calls: string[] = [];
  const reads: string[] = [];
  const remote = new Map<string, string>();
  const events: ReconcilerEvent[] = [];
  const Queue = resource<{
    Key: { name: string };
    CreateParams: { name: string; region: string };
    UpdateParams: {};
    ReadResult: { name: string; region: string };
  }>({
    type: "test/approval/Queue",
    provider: "test",
    replaceCreatesFirst,
    deletes: ({ name }) => (name.startsWith("empty") ? false : "messages"),
  })
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        immutable: true,
        value: string(),
      },
      region: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: string(),
      },
    } as const)
    .defineOperations({
      create: async ({ name, region }) => {
        calls.push("create " + name);
        remote.set(name, region);
      },
      read: async ({ name }) => {
        reads.push(name);
        return { name, region: remote.get(name)! };
      },
      delete: async ({ name }) => {
        calls.push("delete " + name);
        remote.delete(name);
      },
      rejectChange: (_old, desired) =>
        desired?.region === "refused" ? "protected" : undefined,
    });
  const queue = (id: string, name = id, region = "a") =>
    new Queue(id, { config: { name, region } });
  const options = (
    resources: BaseResource[],
    command: "deploy" | "destroy" = "deploy",
    account = "123",
  ) => ({
    deployment: {
      deployment,
      resources,
      command,
      accounts: [{ name: "test", account, region: "one" }],
    },
    runtime,
    emit: (event: ReconcilerEvent) => {
      events.push(event);
    },
  });
  return { runtime, queue, calls, reads, remote, options, events };
}

it.each([true, false])(
  "binds approval to the old copy and account, create first %s",
  async (first) => {
    const { runtime, queue, calls, options } = setup(first);
    try {
      await deployApp({ ...options([queue("q")]), executionId: "initial" });
      calls.length = 0;
      const next = options([queue("q", "empty-new")]);
      const review = await reviewApp(next);
      expect(review.approval.code).toMatch(/^[a-f0-9]{8}$/);
      expect(review.nodes).toMatchObject([
        { decision: "replace", deletes: "messages" },
      ]);
      const unrelated = options([queue("other"), queue("q", "empty-new")]);
      expect((await reviewApp(unrelated)).approval).toEqual(review.approval);
      const wrong = options([queue("q", "empty-new")], "deploy", "another");
      await expect(
        deployApp({
          ...wrong,
          approval: review.approval,
          executionId: "wrong",
        }),
      ).rejects.toSatisfy(ApprovalRequiredError.is);
      await expect(
        deployApp({ ...unrelated, executionId: "missing" }),
      ).rejects.toSatisfy(ApprovalRequiredError.is);
      expect(calls).toEqual([]);
      await deployApp({
        ...next,
        approval: review.approval,
        executionId: "approved",
      });
      const ordered = ["create empty-new", "delete q"];
      expect(calls).toEqual(first ? ordered : ordered.reverse());
      expect((await runtime.state.values())[0]?.retired).toBeUndefined();
    } finally {
      runtime.close();
    }
  },
);

it("stops before independent work when the same ID has a new copy", async () => {
  const { runtime, queue, calls, options } = setup();
  try {
    await deployApp({ ...options([queue("q")]), executionId: "initial" });
    const next = options([queue("other"), queue("q", "final")]);
    const { approval } = await reviewApp(next);
    await deployApp({
      ...options([queue("q", "new")]),
      executionId: "race",
      approval: "all",
    });
    calls.length = 0;
    expect((await reviewApp(next)).approval).not.toEqual(approval);
    await expect(
      deployApp({ ...next, approval, executionId: "stale" }),
    ).rejects.toSatisfy(ApprovalRequiredError.is);
    expect(calls).toEqual([]);
  } finally {
    runtime.close();
  }
});

it("checks every destroy delete under the hold including lossless additions", async () => {
  const { runtime, queue, calls, options } = setup();
  try {
    const destroy = options([queue("q"), queue("declared")], "destroy");
    expect((await reviewApp(destroy)).nodes).toEqual([]);
    await deployApp({ ...options([queue("q")]), executionId: "initial" });
    const { approval } = await reviewApp(destroy);
    await deployApp({
      ...options([queue("q"), queue("empty")]),
      executionId: "race",
    });
    calls.length = 0;
    await expect(
      destroyApp({ ...destroy, approval, executionId: "stale" }),
    ).rejects.toSatisfy(ApprovalRequiredError.is);
    await expect(
      destroyApp({ ...destroy, executionId: "missing" }),
    ).rejects.toSatisfy(ApprovalRequiredError.is);
    expect(calls).toEqual([]);
    const review = await reviewApp(destroy);
    expect(review.nodes.map((node) => node.deletes)).toEqual([
      false,
      "messages",
    ]);
    await destroyApp({
      ...destroy,
      approval: review.approval,
      executionId: "approved",
    });
    expect(calls.sort()).toEqual(["delete empty", "delete q"]);
  } finally {
    runtime.close();
  }
});

it("reads drift once, keeps the queue and rejects after finishing independent work", async () => {
  const { runtime, queue, calls, reads, options, remote, events } = setup(true);
  try {
    await deployApp({ ...options([queue("q")]), executionId: "initial" });
    remote.set("q", "outside");
    calls.length = reads.length = events.length = 0;
    const next = options([queue("q"), queue("other")]);
    const review = await reviewApp(next);
    expect(reads).toEqual([]);
    await expect(
      deployApp({ ...next, approval: review.approval, executionId: "drift" }),
    ).rejects.toThrow();
    expect(calls).toEqual(["create other"]);
    expect(reads.filter((id) => id === "q")).toEqual(["q"]);
    const row = events.find(
      (event) =>
        event.event === "reconciler.resource.finished" &&
        event.outcome === "needs-approval",
    );
    expect(row).toMatchObject({
      resourceId: next.deployment.resources[0]!.id,
      deletes: "messages",
      oldCopy: "kept",
      replace: expect.stringMatching(/@[0-9a-f]{8}$/),
    });
    expect(events.at(-1)).toMatchObject({
      event: "reconciler.run.finished",
      status: "failed",
      created: 1,
      "needs-approval": 1,
    });
    if (row?.event !== "reconciler.resource.finished") {
      throw new Error("missing result");
    }
    const retry = {
      ...options([queue("q"), queue("other")]),
      overrides: { replace: [parseReplaceTarget(row.replace!)] },
    };
    const approved = await reviewApp(retry);
    await deployApp({
      ...retry,
      approval: approved.approval,
      executionId: "retry",
    });
    expect(calls).toContain("delete q");
  } finally {
    runtime.close();
  }
});

it("all never suppresses a class refusal", async () => {
  const { runtime, queue, calls, options } = setup();
  try {
    await deployApp({ ...options([queue("q")]), executionId: "initial" });
    calls.length = 0;
    await expect(
      deployApp({
        ...options([queue("q", "q", "refused")]),
        approval: "all",
        executionId: "refused",
      }),
    ).rejects.toThrow(/protected/);
    expect(calls).toEqual([]);
  } finally {
    runtime.close();
  }
});

it("reports an approval error when a reviewed --replace target disappears", async () => {
  const { runtime, queue, calls, options } = setup();
  try {
    const next = options([queue("q")]);
    await deployApp({ ...next, executionId: "first" });
    const [node] = (await reviewApp(next)).nodes;
    const overrides = {
      replace: [{ id: node!.id, instanceHash: node!.instanceHash }],
    };
    const { approval } = await reviewApp({ ...next, overrides });
    await destroyApp({
      ...options([queue("q")], "destroy"),
      approval: "all",
      executionId: "race",
    });
    calls.length = 0;
    await expect(
      deployApp({ ...next, overrides, approval, executionId: "stale" }),
    ).rejects.toSatisfy(ApprovalRequiredError.is);
    expect(calls).toEqual([]);
  } finally {
    runtime.close();
  }
});

it.each(["deploy", "destroy"] as const)(
  "rechecks %s when a competing writer adds an orphan while the run waits for the hold",
  async (workflow) => {
    const { runtime, queue, calls, options } = setup();
    try {
      const original = queue("q");
      await deployApp({ ...options([original]), executionId: "initial" });
      const next = options([queue("q", "new"), queue("other")], workflow);
      const { approval } = await reviewApp(next);
      const hold = runtime.storeClient.store(
        deploymentHoldStore,
        runtime.deploymentId,
      );
      await hold.update(() => ({
        version: 2 as const,
        lease: { executionId: "holder", expiresAt: Date.now() + 60000 },
      }));
      calls.length = 0;
      let waited = false;
      const run = workflow === "deploy" ? deployApp : destroyApp;
      await expect(
        run({
          ...next,
          approval,
          executionId: "waiting",
          emit: async (event) => {
            if (event.event !== "reconciler.hold.waiting") return;
            waited = true;
            const id = queue("added").id;
            const originalState = await runtime.state.snapshot(original.id);
            await runtime.storeClient
              .store(resourceStateStore, runtime.state.storeId(id))
              .update(() => ({
                ...originalState.state!,
                id,
                params: { name: "added", region: "a" },
                output: { name: "added", region: "a" },
              }));
            await hold.update(() => ({ version: 2 as const, lease: null }));
          },
        }),
      ).rejects.toSatisfy(ApprovalRequiredError.is);
      expect(waited).toBe(true);
      expect(calls).toEqual([]);
      expect(await runtime.state.values()).toHaveLength(2);
    } finally {
      runtime.close();
    }
  },
);
