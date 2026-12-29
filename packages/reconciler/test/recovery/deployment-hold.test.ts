import { REDELIVERY_DELAY_BASE } from "@notation/durable/runtime";
import {
  changeSignal,
  resource,
  ResourceOperationPendingError,
  type ResourceType,
} from "../helpers/resources";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as durable from "../../src/durable";
import type { ReconcilerEvent } from "../../src/events";
import {
  RETRY_AFTER_MS,
  PAST_RETRY_MS,
  createRuntime,
  readHolder,
} from "../helpers/deployment-runtime";

describe("deployment hold", () => {
  it("serializes concurrent deployments through durable store waiting", async () => {
    let unblockCreate!: () => void;
    const blocked = new Promise<void>((resolve) => {
      unblockCreate = resolve;
    });
    let started!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const create = vi.fn(async () => {
      started();
      await blocked;
    });
    const TestResource = resource({
      type: "test/durable/concurrent",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({ create, delete: async () => undefined });
    const runtime = createRuntime([new TestResource("shared")], "concurrent");

    const first = runtime.run("deployment-a");
    await createStarted;
    await runtime.run("deployment-b");
    expect(create).toHaveBeenCalledOnce();

    unblockCreate();
    await first;
    // Releasing the hold wakes the waiting execution.
    await runtime.run("deployment-b");

    expect(create).toHaveBeenCalledOnce();
    expect(await runtime.state.values()).toHaveLength(1);
    runtime.close();
  });

  it("does not commit a release when the next execution already holds the deployment", async () => {
    const runtime = createRuntime([], "late-release");
    const hold = runtime.storeClient.store(
      durable.deploymentHoldStore,
      "late-release",
    );
    const update = runtime.storeClient.updateStore;
    let second: Awaited<ReturnType<typeof hold.get>> | undefined;
    vi.spyOn(runtime.storeClient, "updateStore").mockImplementation(
      async (params) => {
        if (params.stepId?.stepKey === "notation:hold:release") {
          await hold.update(() => ({
            holder: { executionId: "second", expiresAt: Date.now() + 60_000 },
          }));
          second = await hold.get();
        }
        return update(params);
      },
    );
    try {
      expect((await runtime.run("first")).status).toBe("completed");
      expect(await hold.get()).toEqual(second);
    } finally {
      runtime.close();
    }
  });

  it("keeps the released journal format and replays without releasing a successor", async () => {
    const stepKey = "notation:hold:release";
    const runtime = createRuntime([], "replay", { crashAfterStep: stepKey });
    try {
      await expect(runtime.run("first")).rejects.toThrow(
        "simulated process crash",
      );
      await runtime.abandon("first");
      const recorded = await runtime.runtime.heap.readStep({
        executionId: "first",
        stepKey,
      });
      expect(recorded?.meta.kind).toBe("store.update");

      const hold = runtime.storeClient.store(
        durable.deploymentHoldStore,
        "replay",
      );
      await hold.update(() => ({
        holder: { executionId: "second", expiresAt: Date.now() + 60_000 },
      }));
      const second = await hold.get();
      expect((await runtime.run("first")).status).toBe("completed");
      expect(await hold.get()).toEqual(second);
    } finally {
      runtime.close();
    }
  });

  it("releases the deployment hold when the workflow throws", async () => {
    let failCreate = true;
    const create = vi.fn(async () => {
      if (failCreate) throw new Error("create rejected");
    });
    const Resource = resource({
      type: "test/durable/hold-release",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({ create, delete: async () => undefined });
    const runtime = createRuntime([new Resource("held")], "hold-release");

    await expect(runtime.run("failed-execution")).rejects.toThrow(
      "create rejected",
    );
    expect(await runtime.execution("failed-execution")).toMatchObject({
      status: "failed",
    });
    expect(await readHolder(runtime, "hold-release")).toBeNull();

    failCreate = false;
    await runtime.run("later-execution");
    expect(await runtime.state.get("held")).toMatchObject({
      lastOperation: "create",
    });
    runtime.close();
  });

  it("keeps the deployment hold when a delivery ends with an infrastructure error", async () => {
    const holders: Array<string | null> = [];
    const Resource = resource({
      type: "test/durable/hold-replay",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => {
          holders.push(await readHolder(runtime, "hold-replay"));
        },
        delete: async () => undefined,
      });
    const runtime = createRuntime(
      [new Resource("first"), new Resource("second")],
      "hold-replay",
      { crashAfterStep: "notation:deploy:first:create:remote:effect:0" },
    );

    await expect(runtime.run("replayed-execution")).rejects.toThrow(
      "simulated process crash",
    );
    expect(await readHolder(runtime, "hold-replay")).toBe("replayed-execution");

    await runtime.run("replayed-execution");
    // The second resource's create is the first uncached work after the
    // crash, so it observes the hold the redelivered execution runs under.
    expect(holders).toEqual(["replayed-execution", "replayed-execution"]);
    expect(await readHolder(runtime, "hold-replay")).toBeNull();
    runtime.close();
  });

  it("emits a hold waiting event when another execution holds the deployment", async () => {
    let unblockCreate!: () => void;
    const blocked = new Promise<void>((resolve) => {
      unblockCreate = resolve;
    });
    let started!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const TestResource = resource({
      type: "test/durable/hold",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => {
          started();
          await blocked;
        },
        delete: async () => undefined,
      });
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime([new TestResource("held")], "hold-waiting", {
      emit: (event) => void events.push(event),
    });

    const first = runtime.run("holder-execution");
    await createStarted;
    await runtime.run("waiter-execution");

    expect(
      events.find((event) => event.event === "reconciler.hold.waiting"),
    ).toMatchObject({
      level: "warn",
      deploymentId: "hold-waiting",
      executionId: "waiter-execution",
      holderExecutionId: "holder-execution",
    });

    unblockCreate();
    await first;
    runtime.close();
  });
});

describe("deployment hold lease", () => {
  // Longer than the clock skip after a crashed delivery.
  const LEASE = 10 * REDELIVERY_DELAY_BASE;

  function defineCounted(type: string, create = vi.fn(async () => {})) {
    const Resource = resource({
      type: type as ResourceType,
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({ create, delete: async () => undefined });
    return { Resource, create };
  }

  function holdOf(runtime: ReturnType<typeof createRuntime>, id: string) {
    return runtime.storeClient.store(durable.deploymentHoldStore, id);
  }

  it("lets a second run acquire the hold of a killed run once its lease expires", async () => {
    const { Resource, create } = defineCounted("test/durable/lease-killed");
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime([new Resource("held")], "lease-killed", {
      leaseDuration: LEASE,
      crashAfterStep: "notation:hold:acquire:0",
      emit: (event) => void events.push(event),
    });

    await expect(runtime.run("killed")).rejects.toThrow(
      "simulated process crash",
    );
    await runtime.lease("killed").stop();
    expect(await readHolder(runtime, "lease-killed")).toBe("killed");

    await expect(runtime.run("rerun")).resolves.toMatchObject({
      status: "suspended",
    });
    expect(create).not.toHaveBeenCalled();
    expect(
      events.filter((event) => event.event === "reconciler.hold.waiting"),
    ).toEqual([
      expect.objectContaining({
        executionId: "rerun",
        holderExecutionId: "killed",
      }),
    ]);

    runtime.advance(LEASE);
    await runtime.run("rerun");
    expect(create).toHaveBeenCalledOnce();
    expect(await readHolder(runtime, "lease-killed")).toBeNull();
    runtime.close();
  });

  it("lets another waiting run acquire the hold when the first run that took it is killed", async () => {
    const { Resource, create } = defineCounted("test/durable/lease-several");
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime([new Resource("held")], "lease-several", {
      leaseDuration: LEASE,
      crashAfterStep: "notation:hold:acquire:1",
      emit: (event) => void events.push(event),
    });
    await holdOf(runtime, "lease-several").update(() => ({
      holder: {
        executionId: "dead",
        expiresAt: runtime.runtime.clock() + LEASE,
      },
    }));

    for (const id of ["first", "second"]) {
      await expect(runtime.run(id)).resolves.toMatchObject({
        status: "suspended",
      });
    }
    runtime.advance(LEASE);
    await expect(runtime.run("first")).rejects.toThrow(
      "simulated process crash",
    );
    await runtime.lease("first").stop();
    expect(await readHolder(runtime, "lease-several")).toBe("first");

    // The second run wakes because the holder changed, and waits for the
    // lease of the first.
    await expect(runtime.run("second")).resolves.toMatchObject({
      status: "suspended",
    });
    expect(create).not.toHaveBeenCalled();

    runtime.advance(LEASE);
    await runtime.run("second");
    expect(create).toHaveBeenCalledOnce();
    expect(await readHolder(runtime, "lease-several")).toBeNull();
    expect(
      events
        .filter((event) => event.event === "reconciler.hold.waiting")
        .map((event) => event.executionId),
    ).toEqual(["first", "second"]);
    runtime.close();
  });

  it("waits for a live holder for longer than the lease, until it releases the hold", async () => {
    let unblock!: () => void;
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    let started!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const create = vi.fn(async () => {
      if (create.mock.calls.length > 1) return;
      started();
      await blocked;
    });
    const { Resource } = defineCounted("test/durable/lease-live", create);
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime([new Resource("held")], "lease-live", {
      leaseDuration: 200,
      renewInterval: 20,
      emit: (event) => void events.push(event),
    });

    const first = runtime.run("live");
    await createStarted;
    await expect(runtime.run("waiter")).resolves.toMatchObject({
      status: "suspended",
    });
    for (let wait = 0; wait < 3; wait++) {
      await sleep(250);
      await expect(runtime.run("waiter")).resolves.toMatchObject({
        status: "suspended",
      });
    }
    expect(create).toHaveBeenCalledOnce();

    unblock();
    await first;
    await runtime.run("waiter");
    expect(await readHolder(runtime, "lease-live")).toBeNull();
    expect(
      events.filter((event) => event.event === "reconciler.hold.waiting"),
    ).toHaveLength(1);
    runtime.close();
  });

  it("fails a waiting run whose lease was released instead of taking the hold", async () => {
    let unblock!: () => void;
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    let started!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const create = vi.fn(async () => {
      if (create.mock.calls.length > 1) return;
      started();
      await blocked;
    });
    const { Resource } = defineCounted("test/durable/lease-aborted", create);
    const runtime = createRuntime([new Resource("held")], "lease-aborted", {
      leaseDuration: LEASE,
    });

    const first = runtime.run("holder");
    await createStarted;
    await expect(runtime.run("aborted")).resolves.toMatchObject({
      status: "suspended",
    });
    // As after Ctrl-C in a host that goes on running the execution.
    await runtime.lease("aborted").release();

    unblock();
    await first;
    const hold = holdOf(runtime, "lease-aborted");
    const released = await hold.get();
    await expect(runtime.run("aborted")).rejects.toMatchObject({
      name: "DeploymentHoldLostError",
    });
    expect(create).toHaveBeenCalledOnce();
    // The run wrote nothing to the hold: it neither took nor released it.
    expect((await hold.get()).version).toBe(released.version);
    runtime.close();
  });

  it("renews an expired lease that no other run took, and continues", async () => {
    const create = vi.fn(async () => {
      // The process sleeps past the end of its lease.
      runtime.advance(LEASE * 2);
    });
    const { Resource } = defineCounted("test/durable/lease-renewed", create);
    const runtime = createRuntime(
      [new Resource("first"), new Resource("second")],
      "lease-renewed",
      { leaseDuration: LEASE },
    );

    await runtime.run("sleeper");
    expect(create).toHaveBeenCalledTimes(2);
    expect(await readHolder(runtime, "lease-renewed")).toBeNull();
    runtime.close();
  });

  it.each([
    {
      name: "fails before its next cloud operation when another execution took the hold",
      holder: () => ({ executionId: "other", expiresAt: Date.now() + 60_000 }),
      left: "other",
    },
    {
      name: "fails when it finds the hold released by another execution, and doesn't take it again",
      holder: () => null,
      left: null,
    },
  ])("$name", async ({ holder, left }) => {
    const create = vi.fn(async () => {
      if (create.mock.calls.length > 1) return;
      runtime.advance(LEASE * 2);
      await holdOf(runtime, "lease-lost").update(() => ({ holder: holder() }));
    });
    const { Resource } = defineCounted("test/durable/lease-lost", create);
    // The second depends on the first, so that its create is the next
    // operation.
    const first = new Resource("first");
    const second = new Resource("second");
    second.dependOn(first);
    const runtime = createRuntime([first, second], "lease-lost", {
      leaseDuration: LEASE,
    });

    await expect(runtime.run("asleep")).rejects.toMatchObject({
      name: "DeploymentHoldLostError",
    });
    expect(create).toHaveBeenCalledOnce();
    expect(await readHolder(runtime, "lease-lost")).toBe(left);
    await expect(runtime.lease("asleep").assertHeld()).rejects.toBeInstanceOf(
      durable.DeploymentHoldLostError,
    );
    runtime.close();
  });

  it("sends no other request of a create once another execution took the hold", async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      response.end();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    onTestFinished(() => void server.close());
    const { port } = server.address() as AddressInfo;
    const send = (method: string, path: string) =>
      fetch(`http://127.0.0.1:${port}/${path}`, { method });

    const create = vi.fn(async () => {
      await send("PUT", "first");
      runtime.advance(LEASE * 2);
      await send("PUT", "renewed");
      runtime.advance(LEASE * 2);
      await holdOf(runtime, "lease-lost-call").update(() => ({
        holder: { executionId: "other", expiresAt: Date.now() + 60_000 },
      }));
      await send("GET", "read");
      await send("PUT", "last");
    });
    const { Resource } = defineCounted("test/durable/lost-call", create);
    const runtime = createRuntime([new Resource("held")], "lease-lost-call", {
      leaseDuration: LEASE,
    });

    await expect(runtime.run("asleep")).rejects.toMatchObject({
      name: "DeploymentHoldLostError",
    });
    expect(requests).toEqual(["PUT /first", "PUT /renewed", "GET /read"]);
    expect(await runtime.state.get("held")).toMatchObject({
      lastOperation: "creating",
    });
    runtime.close();
  });

  it("blocks delayed provider retries after a successful release", async () => {
    const retry = Promise.withResolvers<void>();
    const sent: string[] = [];
    const server = createServer((request, response) => {
      sent.push(request.method!);
      response.end();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    onTestFinished(() => void server.close());
    const { port } = server.address() as AddressInfo;
    let delayed!: Promise<Response>;
    const create = vi.fn(async () => {
      delayed = retry.promise.then(() =>
        fetch(`http://127.0.0.1:${port}/late`, { method: "PUT" }),
      );
    });
    const { Resource } = defineCounted("test/durable/stopped", create);
    const runtime = createRuntime([new Resource("held")], "stopped");
    onTestFinished(() => runtime.close());

    await runtime.run("first");
    expect(await readHolder(runtime, "stopped")).toBeNull();
    retry.resolve();
    await expect(delayed).rejects.toThrow("no longer holds");
    expect(sent).toEqual([]);
  });

  it("does not let fetch repeat a change on a redirect without a check", async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url!);
      if (request.url === "/first") {
        response.writeHead(307, { location: "/second" });
      }
      response.end();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    onTestFinished(() => void server.close());
    const { port } = server.address() as AddressInfo;
    const create = vi.fn(async () => {
      await fetch(`http://127.0.0.1:${port}/first`, { method: "PUT" });
    });
    const { Resource } = defineCounted("test/durable/redirect", create);
    const runtime = createRuntime([new Resource("held")], "redirect");
    onTestFinished(() => runtime.close());
    await expect(runtime.run("redirected")).rejects.toThrow("fetch failed");
    expect(requests).toEqual(["/first"]);
  });

  it("aborts SDK calls on a stale confirmation and on a confirmed takeover", async () => {
    vi.useFakeTimers();
    const runtime = createRuntime([], "abort", {
      leaseDuration: 60_000,
      renewInterval: 90_000,
    });
    try {
      const hold = holdOf(runtime, "abort");
      await hold.update(() => ({
        holder: { executionId: "a", expiresAt: Date.now() + 60_000 },
      }));
      const lease = runtime.lease("a");
      await lease.assertHeld();
      const first = lease.changeSignal();
      vi.advanceTimersByTime(15_000);
      await lease.renew();
      vi.advanceTimersByTime(15_000);
      expect(first.aborted).toBe(false);
      vi.advanceTimersByTime(15_000);
      expect(first.aborted).toBe(true);

      await lease.assertHeld();
      const second = lease.changeSignal();
      expect(second.aborted).toBe(false);
      await hold.update(() => ({
        holder: { executionId: "b", expiresAt: Date.now() + 60_000 },
      }));
      await expect(lease.renew()).rejects.toThrow("no longer holds");
      expect(second.aborted).toBe(true);
    } finally {
      runtime.close();
      vi.useRealTimers();
    }
  });

  it("cancels a provider's signal when the deployment releases the hold", async () => {
    const create = vi.fn(async () => {
      const signal = changeSignal();
      expect(signal?.aborted).toBe(false);
      await runtime.lease("first").release();
      expect(signal?.aborted).toBe(true);
    });
    const { Resource } = defineCounted("test/durable/abort", create);
    const runtime = createRuntime([new Resource("held")], "abort");
    try {
      await expect(runtime.run("first")).rejects.toThrow("no longer holds");
      expect(create).toHaveBeenCalledOnce();
      expect(changeSignal()).toBeUndefined();
    } finally {
      runtime.close();
    }
  });

  it("checks the acquired hold after joining a timer read from before acquisition", async () => {
    const deploymentId = "lease-waiting";
    const runtime = createRuntime([], deploymentId);
    const hold = holdOf(runtime, deploymentId);
    const empty = await hold.get();
    const pending = Promise.withResolvers<typeof empty>();
    const get = vi.spyOn(hold, "get").mockReturnValueOnce(pending.promise);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const lease = durable.keepDeploymentHold({
      storeClient: {
        store: () => hold,
      } as unknown as typeof runtime.storeClient,
      deploymentId,
      executionId: "a",
      renewInterval: 15_000,
    });

    try {
      vi.advanceTimersByTime(15_000);
      expect(get).toHaveBeenCalledOnce();
      await hold.update(() => ({
        holder: { executionId: "a", expiresAt: Date.now() + 60_000 },
      }));
      const check = lease.assertHeld();
      pending.resolve(empty);
      await expect(check).resolves.toBeUndefined();
      expect(lease.lost).toBe(false);
    } finally {
      pending.resolve(empty);
      await lease.stop();
      vi.useRealTimers();
      runtime.close();
    }
  });

  it("renews the lease again when the renewal took longer than half of it", async () => {
    const runtime = createRuntime([], "lease-slow", { leaseDuration: LEASE });
    const holder = { executionId: "slow", expiresAt: 0 };
    await holdOf(runtime, "lease-slow").update(() => ({ holder }));
    const store = runtime.storeClient.store(
      durable.deploymentHoldStore,
      "lease-slow",
    );
    let renewals = 0;
    const lease = durable.keepDeploymentHold({
      storeClient: {
        store: () => ({
          ...store,
          get: () => store.get(),
          updateFrom: async (...args: Parameters<typeof store.updateFrom>) => {
            const result = await store.updateFrom(...args);
            if (renewals++ === 0) runtime.advance(LEASE);
            return result;
          },
        }),
      } as unknown as typeof runtime.storeClient,
      deploymentId: "lease-slow",
      executionId: "slow",
      duration: LEASE,
      clock: runtime.runtime.clock,
    });

    await lease.assertHeld();
    expect(renewals).toBe(2);
    await lease.stop();
    runtime.close();
  });

  it("leaves the creating record when a create attempt finds the hold lost", async () => {
    const create = vi.fn(async () => {
      if (create.mock.calls.length > 1) return;
      runtime.advance(LEASE * 2);
      await holdOf(runtime, "lease-lost-create").update(() => ({
        holder: { executionId: "other", expiresAt: Date.now() + 60_000 },
      }));
      throw new ResourceOperationPendingError("not ready", {
        retryAfterMs: RETRY_AFTER_MS,
      });
    });
    const { Resource } = defineCounted(
      "test/durable/lease-lost-create",
      create,
    );
    const runtime = createRuntime([new Resource("held")], "lease-lost-create", {
      leaseDuration: LEASE,
    });

    await expect(runtime.run("asleep")).resolves.toMatchObject({
      status: "suspended",
    });
    await sleep(PAST_RETRY_MS);
    await expect(runtime.run("asleep")).rejects.toMatchObject({
      name: "DeploymentHoldLostError",
    });
    expect(create).toHaveBeenCalledOnce();
    // The lost holder doesn't write the record that the create started from.
    expect(await runtime.state.get("held")).toMatchObject({
      lastOperation: "creating",
    });
    expect(await readHolder(runtime, "lease-lost-create")).toBe("other");
    runtime.close();
  });

  it("fails a destroy before its next delete when another execution took the hold", async () => {
    const remove = vi.fn(async () => {
      if (remove.mock.calls.length > 1) return;
      runtime.advance(LEASE * 2);
      await holdOf(runtime, "lease-destroy").update(() => ({
        holder: { executionId: "other", expiresAt: Date.now() + 60_000 },
      }));
    });
    const Resource = resource({
      type: "test/durable/lease-destroy",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({ create: async () => undefined, delete: remove });
    // Destroy deletes the dependent first, and deletes the resource it
    // depends on only after that.
    const first = new Resource("first");
    const runtime = createRuntime(
      [first, new Resource("second", { dependencies: { first } })],
      "lease-destroy",
      { leaseDuration: LEASE },
    );
    await runtime.run("deploy");

    await expect(runtime.destroy("destroy")).rejects.toMatchObject({
      name: "DeploymentHoldLostError",
    });
    expect(remove).toHaveBeenCalledOnce();
    expect(await runtime.state.get("first")).toBeDefined();
    expect(await readHolder(runtime, "lease-destroy")).toBe("other");
    runtime.close();
  });

  it("stops a destroy whose hold is lost while several deletes run, and starts no other delete", async () => {
    const deleted: string[] = [];
    const define = (id: string, remove: () => Promise<void>) =>
      resource({
        type: `test/durable/lease-destroy-${id}` as ResourceType,
        deletes: false,
        provider: "test",
      })
        .defineSchema({})
        .defineOperations({
          create: async () => undefined,
          delete: async () => {
            deleted.push(id);
            await remove();
          },
        });
    const Parent = define("parent", async () => {});
    const Taker = define("taker", async () => {
      runtime.advance(LEASE * 2);
      await holdOf(runtime, "lease-destroy-graph").update(() => ({
        holder: { executionId: "other", expiresAt: Date.now() + 60_000 },
      }));
    });
    const Waiter = define("waiter", async () => {
      throw new ResourceOperationPendingError("not ready", {
        retryAfterMs: RETRY_AFTER_MS,
      });
    });
    const parent = new Parent("parent");
    const runtime = createRuntime(
      [
        parent,
        new Taker("taker", { dependencies: { parent } }),
        new Waiter("waiter", { dependencies: { parent } }),
      ],
      "lease-destroy-graph",
      { leaseDuration: LEASE },
    );
    await runtime.run("deploy");

    await expect(runtime.destroy("destroy")).resolves.toMatchObject({
      status: "suspended",
    });
    await sleep(PAST_RETRY_MS);
    await expect(runtime.destroy("destroy")).rejects.toMatchObject({
      name: "DeploymentHoldLostError",
    });
    // The delete of the taker was in flight when the hold was lost, and
    // finished. The retry of the waiter found the hold lost, and the parent's
    // delete never started.
    expect([...deleted].sort()).toEqual(["taker", "waiter"]);
    expect(await runtime.state.get("taker")).toBeUndefined();
    expect(await runtime.state.get("waiter")).toBeDefined();
    expect(await runtime.state.get("parent")).toBeDefined();
    expect(await readHolder(runtime, "lease-destroy-graph")).toBe("other");
    runtime.close();
  });

  it("acquires a hold in the format before leases without waiting", async () => {
    const { Resource, create } = defineCounted("test/durable/lease-old");
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime([new Resource("held")], "lease-old", {
      emit: (event) => void events.push(event),
    });
    await holdOf(runtime, "lease-old").update(() => ({
      holder: "crashed-before-leases",
    }));

    await expect(runtime.run("new")).resolves.toMatchObject({
      status: "completed",
    });
    expect(create).toHaveBeenCalledOnce();
    expect(events.map((event) => event.event)).not.toContain(
      "reconciler.hold.waiting",
    );
    runtime.close();
  });

  it("renews the lease while the execution is suspended in a delay", async () => {
    let attempts = 0;
    const Pending = resource({
      type: "test/durable/lease-delay",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => {
          attempts += 1;
          if (attempts === 1) {
            throw new ResourceOperationPendingError("not ready", {
              retryAfterMs: 400,
            });
          }
        },
        delete: async () => undefined,
      });
    const runtime = createRuntime([new Pending("pending")], "lease-delay", {
      leaseDuration: 200,
      renewInterval: 20,
    });

    await expect(runtime.run("delayed")).resolves.toMatchObject({
      status: "suspended",
    });
    const expiresAt = async () => {
      const holder = durable.deploymentHolder(
        (await holdOf(runtime, "lease-delay").get()).state,
      );
      return (holder as { expiresAt: number }).expiresAt;
    };
    const before = await expiresAt();
    await sleep(250);
    expect(await expiresAt()).toBeGreaterThan(before);
    expect(await expiresAt()).toBeGreaterThan(Date.now());

    await sleep(200);
    await runtime.run("delayed");
    expect(attempts).toBe(2);
    expect(await readHolder(runtime, "lease-delay")).toBeNull();
    runtime.close();
  });
});
