import {
  connectRemoteRuntime,
  type RemoteStoreRuntime,
} from "@notation/durable/remote";
import {
  deploymentHolder,
  deploymentHoldStore,
  DurableStateBackend,
  keepDeploymentHold,
  legacyResourceStore,
  type DeploymentHoldState,
} from "@notation/reconciler/durable";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { startCoordinator, token } from "./coordinator";

const deployment = "shop:prod";
const path = encodeURIComponent(deployment);

let origin: URL;
beforeEach(async () => {
  origin = await startCoordinator();
});

function post(body: object, options: { token?: string; path?: string } = {}) {
  return fetch(new URL(options.path ?? path, origin), {
    method: "POST",
    headers: { authorization: `Bearer ${options.token ?? token}` },
    body: JSON.stringify(body),
  });
}

async function ask(body: object): Promise<any> {
  const reply = await post(body);
  expect([200, 409]).toContain(reply.status);
  return reply.json();
}

async function lock(run = "one"): Promise<string> {
  return (await ask({ op: "lock", run })).lock;
}

const state = (count: number) =>
  JSON.stringify({ id: "db", output: { count }, unknown: { $$type: "date" } });

const row = (version: number, state: string) => ({
  id: "db",
  instance: expect.any(String),
  version,
  state,
});

const write = (lock: string, expected: number, count: number) =>
  ask({ op: "write", lock, id: "db", expected, state: state(count) });

/** Lets the lease of the holder run out. */
async function expire(): Promise<void> {
  const runtime = await connect();
  const holder = deploymentHolder(await readHold(runtime));
  await runtime.stores.store(deploymentHoldStore, deployment).update(() => ({
    version: 2,
    lease: null,
  }));
  expect(holder).not.toBeNull();
}

async function connect(): Promise<RemoteStoreRuntime> {
  const url = new URL(path, origin).href;
  const runtime = await connectRemoteRuntime({ url, token });
  onTestFinished(() => runtime.close());
  return runtime;
}

async function readHold(runtime: RemoteStoreRuntime) {
  return (await runtime.stores.store(deploymentHoldStore, deployment).get())
    .state;
}

describe("the lock", () => {
  it("is given to one run at a time", async () => {
    const one = await ask({ op: "lock", run: "one" });
    expect(one).toEqual({
      lock: expect.stringMatching(/^blood:one:/),
      records: [],
      legacy: [],
      target: "null",
    });
    expect(await ask({ op: "lock", run: "two" })).toEqual({ refused: "busy" });
    expect(await ask({ op: "unlock", lock: one.lock })).toEqual({});
    expect(await lock("two")).toMatch(/^blood:two:/);
  });

  it("stays the same when the request is repeated", async () => {
    expect(await lock()).toBe(await lock());
  });

  it("is a new one after another run had it", async () => {
    const first = await lock("one");
    await write(first, 0, 1);
    await expire();
    const second = await lock("two");
    await write(second, 1, 2);
    await ask({ op: "unlock", lock: second });

    // Copies of the first run's requests that were delayed.
    expect(await lock("one")).not.toBe(first);
    for (const op of ["renew", "unlock"]) {
      expect(await ask({ op, lock: first })).toEqual({ refused: "lost" });
    }
    expect(await write(first, 2, 3)).toEqual({ refused: "lost" });
    expect(await ask({ op: "records" })).toEqual({
      records: [row(2, state(2))],
      legacy: [],
      target: "null",
    });
  });

  it("keeps the lease that a renewal extends", async () => {
    const runtime = await connect();
    const held = await lock();
    const lease = async () =>
      deploymentHolder(await readHold(runtime)) as { expiresAt: number };
    const before = await lease();
    await ask({ op: "renew", lock: held });
    const after = await lease();
    expect(after.expiresAt).toBeGreaterThanOrEqual(before.expiresAt);
    expect(after.expiresAt - Date.now()).toBeGreaterThan(50_000);
  });
});

describe("a write", () => {
  it("needs the lock", async () => {
    expect(await write("blood:one:x", 0, 1)).toEqual({ refused: "lost" });
    expect(await write("", 0, 1)).toEqual({ refused: "lost" });
    expect(await ask({ op: "records" })).toEqual({
      records: [],
      legacy: [],
      target: "null",
    });
  });

  it("gives the same result when it is repeated, and is refused when it is late", async () => {
    const held = await lock();
    expect(await write(held, 0, 1)).toEqual({});
    expect(await write(held, 0, 1)).toEqual({});
    expect(await write(held, 1, 2)).toEqual({});
    expect(await write(held, 0, 1)).toEqual({ refused: "changed" });
    const remove = { op: "remove", lock: held, id: "db", expected: 2 };
    expect(await ask(remove)).toEqual({});
    expect(await ask(remove)).toEqual({});
    expect(await write(held, 0, 1)).toEqual({ refused: "changed" });
    expect(await ask({ op: "records" })).toEqual({
      records: [row(3, "null")],
      legacy: [],
      target: "null",
    });
  });

  it("is read by TypeScript, which removes nothing that it doesn't know", async () => {
    await write(await lock(), 0, 1);
    const backend = new DurableStateBackend(
      (await connect()).stores,
      deployment,
    );
    expect(await backend.values()).toHaveLength(1);
  });
});

describe("the upgrade of the IDs", () => {
  const old = {
    id: "orders",
    type: "aws/sqs/Queue",
    provider: "@notation/aws/resources",
    group: null,
    config: {},
    params: {},
    output: {},
    lastOperation: "create" as const,
    lastOperationAt: "2026-12-28T00:00:00.000Z",
    pendingDelete: true,
  };
  const id = "aws:sqs-queue:orders";

  /** Leaves a record as a deploy of v0.40 does. */
  async function seed() {
    const { stores } = await connect();
    const step = { executionId: "old", stepKey: "lock" };
    await stores.updateStore({
      definition: deploymentHoldStore,
      id: deployment,
      updater: () => ({ holder: { executionId: "old", expiresAt: 0 } }),
      stepId: step,
    });
    await stores.updateStore({
      definition: legacyResourceStore,
      id: `${path}:orders`,
      updater: () => old,
      stepId: { ...step, stepKey: "write" },
    });
    await stores
      .store(deploymentHoldStore, deployment)
      .update(() => ({ holder: null }));
    return stores;
  }

  it("moves every record at once, for the holder of the lock", async () => {
    const backend = new DurableStateBackend(await seed(), deployment);
    const { lock: held, legacy } = await ask({ op: "lock", run: "one" });
    const from = legacy.map(({ id, version }: any) => ({ id, version }));
    const copy = { id, expected: 0, state: JSON.stringify({ ...old, id }) };
    const upgrade = { op: "upgrade", lock: held, from, copies: [copy] };
    expect(await ask({ ...upgrade, lock: "blood:one:x" })).toEqual({
      refused: "lost",
    });
    expect(await ask({ ...upgrade, from: [] })).toEqual({ refused: "changed" });
    expect((await ask({ op: "records" })).records).toEqual([]);

    const after = await ask(upgrade);
    expect(await ask(upgrade)).toEqual(after);
    expect(await ask({ op: "records" })).toEqual(after);
    expect(after.records).toMatchObject([{ id, version: 1 }]);
    expect(after.legacy).toMatchObject([{ id: ":notation:resource-ids" }]);
    expect(await backend.values()).toMatchObject([{ id, pendingDelete: true }]);
  });

  it("is open to TypeScript, and shuts v0.40 out", async () => {
    const stores = await seed();
    const backend = new DurableStateBackend(stores, deployment);
    const executionId = "new";
    const lock = (state: DeploymentHoldState) =>
      stores.updateStore({
        definition: deploymentHoldStore,
        id: deployment,
        updater: () => state,
        stepId: { executionId, stepKey: crypto.randomUUID() },
      });
    const lease = { executionId, expiresAt: 0 };
    await lock({ holder: lease });
    const kept = keepDeploymentHold({
      storeClient: stores,
      deploymentId: deployment,
      executionId,
    });
    await backend.upgrade(kept);
    expect(await backend.values()).toMatchObject([{ id, pendingDelete: true }]);
    await kept.release();
    await expect(lock({ holder: lease })).rejects.toThrow("Update Notation");
    await lock({ version: 2, lease });
  });
});

it("keeps the AWS target that a run with the lock saves", async () => {
  const backend = new DurableStateBackend((await connect()).stores, deployment);
  const west = { accountId: "111111111111", region: "eu-west-2" };
  const target = JSON.stringify({ aws: west });
  const refused = { op: "target", lock: "blood:one:x", state: target };
  expect(await ask(refused)).toEqual({ refused: "lost" });
  // This read adds the row, which a CLI has to read as no target.
  expect(await backend.awsTarget()).toBeUndefined();
  expect((await ask({ op: "records" })).target).toBe('{"aws":null}');

  expect(
    await ask({ op: "target", lock: await lock(), state: target }),
  ).toEqual({});
  expect(await backend.awsTarget()).toEqual(west);
  expect((await ask({ op: "records" })).target).toBe(target);
});

it("takes turns with the writes of a WebSocket", async () => {
  const runtime = await connect();
  const held = await lock();
  // Each update reads the row and then changes it if it is still the same.
  // Losers try again, so the time grows with the square of the number.
  const hold = runtime.stores.store(deploymentHoldStore, deployment);
  const updates = Array.from({ length: 10 }, () => hold.update(() => {}));
  const writes = Array.from({ length: 10 }, (_, i) =>
    ask({ op: "write", lock: held, id: `r${i}`, expected: 0, state: state(i) }),
  );
  await Promise.all(updates);
  expect(await Promise.all(writes)).toEqual(writes.map(() => ({})));
  const { records } = await ask({ op: "records" });
  expect(records).toHaveLength(10);
  // Each change of the lock added one to its version.
  expect((await hold.get()).version).toBe(1 + 10 + 10);
}, 30_000);

it("refuses a wrong token, path or operation", async () => {
  expect((await post({ op: "records" }, { token: "x" })).status).toBe(401);
  expect((await post({ op: "records" }, { path: "a/b" })).status).toBe(400);
  expect((await post({ op: "records" }, { path: "" })).status).toBe(400);
  expect((await post({ op: "other" })).status).toBe(409);
});
