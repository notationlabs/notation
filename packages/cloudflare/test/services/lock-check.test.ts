import {
  connectRemoteRuntime,
  type RemoteStoreRuntime,
} from "@notation/durable/remote";
import {
  deploymentHolder,
  deploymentHoldStore,
  deploymentTargetStore,
  DurableStateBackend,
  resourceStateStore,
} from "@notation/reconciler/durable";
import { InfrastructureError } from "@notation/durable/runtime";
import { beforeEach, expect, it, onTestFinished } from "vitest";
import { startCoordinator, token } from "./coordinator";

const deployment = "shop:prod";
const record = {
  id: "db",
  type: "test/state",
  provider: "test",
  group: null,
  config: {},
  params: {},
  output: {},
  lastOperation: "create" as const,
  lastOperationAt: "2026-12-28T00:00:00.000Z",
};

let runtime: RemoteStoreRuntime;
beforeEach(async () => {
  runtime = await connect(await startCoordinator());
});

async function connect(origin: URL, clock?: () => number) {
  const url = new URL(encodeURIComponent(deployment), origin).href;
  const connected = await connectRemoteRuntime({ url, token, clock });
  onTestFinished(() => connected.close());
  return connected;
}

const step = (executionId: string, stepKey: string) => ({
  stepId: { executionId, stepKey },
});

/** Takes the lock in a step, as a deploy does. */
function lock(executionId: string, expiresAt = Date.now() + 60_000) {
  return runtime.stores.updateStore({
    definition: deploymentHoldStore,
    id: deployment,
    updater: () => ({ holder: { executionId, expiresAt } }),
    ...step(executionId, "lock"),
  });
}

function unlock() {
  return runtime.stores
    .store(deploymentHoldStore, deployment)
    .update(() => ({ holder: null }));
}

function write(executionId: string | undefined, stepKey = "write") {
  return runtime.stores.updateStore({
    definition: resourceStateStore,
    id: `${encodeURIComponent(deployment)}:db`,
    updater: () => record,
    ...(executionId && step(executionId, stepKey)),
  });
}

const db = () => new DurableStateBackend(runtime.stores, deployment).get("db");

it("refuses a record from an execution without the lock", async () => {
  await expect(write("a")).rejects.toThrow(InfrastructureError);
  await lock("a");
  await expect(write("b")).rejects.toThrow(InfrastructureError);
  await expect(write(undefined)).rejects.toThrow(
    /cloud may already have changed.*Update Notation.*run the command again/,
  );
  expect(await db()).toBeUndefined();

  await write("a");
  await unlock();
  await expect(write("a", "later")).rejects.toThrow(InfrastructureError);
  // The step is already done, so this returns its result.
  await write("a");
  expect(await db()).toMatchObject({ id: "db", version: 1 });
});

it("refuses to remove a record without the lock", async () => {
  await lock("a");
  await write("a");
  await unlock();
  await lock("b");
  const definition = resourceStateStore;
  const id = `${encodeURIComponent(deployment)}:db`;
  const snapshot = await runtime.stores.getStore({ definition, id });
  const remove = (executionId: string) =>
    runtime.stores.deleteStoreFrom({
      definition,
      id,
      snapshot,
      ...step(executionId, "remove"),
    });
  await expect(remove("a")).rejects.toThrow(InfrastructureError);
  await expect(runtime.stores.deleteStore({ definition, id })).rejects.toThrow(
    InfrastructureError,
  );
  expect(await db()).toMatchObject({ id: "db" });
  expect(await remove("b")).toEqual({ deleted: true });
});

it("refuses the rotations of an execution without the lock", async () => {
  const state = new DurableStateBackend(runtime.stores, deployment);
  await lock("a");
  await state.recordApplied("a", { token: 1 });
  await unlock();
  await lock("b");
  await state.recordApplied("b", { token: 2 });
  await expect(state.recordApplied("a", { token: 1 })).rejects.toThrow(
    InfrastructureError,
  );
  expect(await state.appliedRotations("b")).toEqual({ token: 2 });
});

it("refuses the AWS target of an execution without the lock", async () => {
  const aws = { accountId: "111111111111", region: "eu-west-2" };
  const save = (options: object) =>
    runtime.stores.updateStore({
      definition: deploymentTargetStore,
      id: deployment,
      updater: () => ({ aws }),
      ...options,
    });
  await lock("a");
  await expect(save({})).rejects.toThrow(InfrastructureError);
  await expect(save(step("b", "save"))).rejects.toThrow(InfrastructureError);
  await save(step("a", "save"));
  const state = new DurableStateBackend(runtime.stores, deployment);
  expect(await state.awsTarget()).toEqual(aws);
});

it("refuses a lock without a step, as released Blood takes it", async () => {
  const hold = runtime.stores.store(deploymentHoldStore, deployment);
  await expect(
    hold.update(() => ({
      holder: { executionId: "a", expiresAt: Date.now() + 60_000 },
    })),
  ).rejects.toThrow("Update Notation");
});

it("times the lease with its own clock", async () => {
  // The client's clock is an hour behind, and then an hour ahead.
  await lock("a", Date.now() - 3_600_000);
  await expect(lock("b", Date.now() + 3_600_000)).rejects.toThrow(
    InfrastructureError,
  );
  const hold = runtime.stores.store(deploymentHoldStore, deployment);
  await hold.update(() => ({
    holder: { executionId: "a", expiresAt: Date.now() + 3_600_000 },
  }));
  const holder = deploymentHolder((await hold.get()).state);
  expect(holder).toMatchObject({ executionId: "a" });
  const left = (holder as { expiresAt: number }).expiresAt - Date.now();
  expect(left).toBeGreaterThan(50_000);
  expect(left).toBeLessThanOrEqual(60_000);
});

it("does not renew the new holder when the previous workflow finishes", async () => {
  await lock("a");
  await unlock();
  await lock("b");
  const hold = runtime.stores.store(deploymentHoldStore, deployment);
  const first = await hold.get();
  await new Promise((resolve) => setTimeout(resolve, 50));

  // Older engines submit this update even when the holder has changed.
  await runtime.stores.updateStore({
    definition: deploymentHoldStore,
    id: deployment,
    ...step("a", "notation:hold:release"),
    updater: (draft) => {
      if (
        "holder" in draft &&
        typeof draft.holder === "object" &&
        draft.holder?.executionId === "a"
      ) {
        draft.holder = null;
      }
    },
  });

  expect((await hold.get()).state).toEqual(first.state);
});
