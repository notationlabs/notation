/**
 * A deploy or destroy whose hold is released while one of its provider calls
 * runs, as when a long-lived host aborts it. The call finishes, and the
 * execution then knows that it does not hold the deployment. It must not
 * write state or call the provider after that, and the next deploy must
 * recover from the record that it left.
 */
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "../helpers/resources";
import { describe, expect, it } from "vitest";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

type Operation = "create" | "read" | "update" | "delete";

function createWorld() {
  const live = new Map<string, string>();
  const calls: string[] = [];
  const unreadable = new Set<string>();
  /** Runs in a provider call, after the call changed the provider. */
  const during: { [operation in Operation]?: () => Promise<void> } = {};
  const Item = resource({
    type: "test/lost-hold/item",
    deletes: false,
    provider: "test",
  })
    // Cast, as a resource without API types accepts no named key.
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        value: v.string(),
      },
      label: { propertyType: "param", presence: "required", value: v.string() },
      revision: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
    } as any)
    .defineOperations({
      create: async ({ name, label }: any) => {
        calls.push(`create ${name}`);
        live.set(name, label);
        await during.create?.();
      },
      read: async ({ name }: any) => {
        calls.push(`read ${name}`);
        await during.read?.();
        if (unreadable.has(name)) throw new Error(`cannot read ${name}`);
        const label = live.get(name);
        if (label === undefined) throw new ResourceNotFoundError(name);
        return { name, label, revision: `${name}-${label}` } as any;
      },
      update: async ({ name }: any, _patch: any, { label }: any) => {
        calls.push(`update ${name}`);
        live.set(name, label);
        await during.update?.();
      },
      delete: async ({ name }: any) => {
        calls.push(`delete ${name}`);
        if (!live.delete(name)) throw new ResourceNotFoundError(name);
        await during.delete?.();
      },
    });
  return {
    live,
    calls,
    unreadable,
    during,
    registry: createResourceRegistry([Item]),
    declare: (label: string) => [
      new Item("a", { config: { name: "a", label } }),
    ],
  };
}

type World = ReturnType<typeof createWorld>;
type TestRuntime = ReturnType<typeof createRuntime>;

/**
 * Makes the next call of `operation` release the hold of `executionId`.
 * Returns the state record and the provider calls at that point.
 */
function loseHoldDuring(
  operation: Operation,
  { world, runtime }: { world: World; runtime: TestRuntime },
  executionId: string,
) {
  const atLoss: { record?: unknown; calls?: string[] } = {};
  world.during[operation] = async () => {
    delete world.during[operation];
    const lease = runtime.leaseOf(executionId);
    await lease.release();
    await expect(lease.assertHeld()).rejects.toThrow("no longer holds");
    atLoss.record = await runtime.state.get("a");
    atLoss.calls = [...world.calls];
  };
  return atLoss;
}

const start = () => {
  const world = createWorld();
  const runtime = createRuntime({ registry: world.registry });
  return { world, runtime };
};

describe("after the hold is lost during a provider call", () => {
  it.each<{ operation: Operation; left: object }>([
    {
      operation: "update",
      left: { params: { label: "1" }, pendingUpdate: { fields: ["label"] } },
    },
    {
      operation: "read",
      left: { params: { label: "1" }, pendingUpdate: { fields: ["label"] } },
    },
  ])(
    "an update leaves the record as it was before the $operation",
    async ({ operation, left }) => {
      const { world, runtime } = start();
      await runtime.deploy("first", world.declare("1"));
      const atLoss = loseHoldDuring(operation, { world, runtime }, "second");
      await expect(
        runtime.deploy("second", world.declare("2")),
      ).rejects.toThrow("no longer holds");

      const record = await runtime.state.get("a");
      expect(record).toMatchObject(left);
      expect(record).toEqual(atLoss.record);
      expect(world.calls).toEqual(atLoss.calls);

      await runtime.deploy("third", world.declare("2"));
      expect(await runtime.state.get("a")).toMatchObject({
        params: { label: "2" },
        output: { revision: "a-2" },
      });
      expect((await runtime.state.get("a"))!.pendingUpdate).toBeUndefined();
      runtime.close();
    },
  );

  it("a read that finishes an earlier update leaves `needsRead` in the record", async () => {
    const { world, runtime } = start();
    world.unreadable.add("a");
    await expect(runtime.deploy("first", world.declare("1"))).rejects.toThrow(
      "cannot read a",
    );
    world.unreadable.clear();
    const atLoss = loseHoldDuring("read", { world, runtime }, "second");
    await expect(runtime.deploy("second", world.declare("1"))).rejects.toThrow(
      "no longer holds",
    );

    const record = await runtime.state.get("a");
    expect(record).toMatchObject({ needsRead: true });
    expect(record).toEqual(atLoss.record);
    await runtime.deploy("third", world.declare("1"));
    expect((await runtime.state.get("a"))!.needsRead).toBeUndefined();
    expect(world.calls.filter((call) => call === "create a")).toHaveLength(1);
    runtime.close();
  });

  it.each<{ operation: Operation; left: object }>([
    { operation: "create", left: { lastOperation: "creating" } },
    {
      operation: "read",
      left: { lastOperation: "create", needsRead: true },
    },
  ])(
    "a create leaves the last record that it wrote before the $operation",
    async ({ operation, left }) => {
      const { world, runtime } = start();
      const atLoss = loseHoldDuring(operation, { world, runtime }, "first");
      await expect(runtime.deploy("first", world.declare("1"))).rejects.toThrow(
        "no longer holds",
      );

      const record = await runtime.state.get("a");
      expect(record).toMatchObject(left);
      expect(record).toEqual(atLoss.record);
      expect(world.calls).toEqual(atLoss.calls);

      await runtime.deploy("second", world.declare("1"));
      expect(world.calls.filter((call) => call === "create a")).toHaveLength(1);
      expect(await runtime.state.get("a")).toMatchObject({
        lastOperation: "create",
      });
      runtime.close();
    },
  );

  it("a failed create does not write back the record that it started from", async () => {
    const { world, runtime } = start();
    const atLoss = loseHoldDuring("create", { world, runtime }, "first");
    const lose = world.during.create!;
    world.during.create = async () => {
      await lose();
      world.live.clear();
      throw new Error("refused");
    };
    await expect(runtime.deploy("first", world.declare("1"))).rejects.toThrow(
      "no longer holds",
    );
    expect(await runtime.state.get("a")).toEqual(atLoss.record);
    runtime.close();
  });

  it("a delete leaves the record, and the next destroy removes it", async () => {
    const { world, runtime } = start();
    await runtime.deploy("first", world.declare("1"));
    const atLoss = loseHoldDuring("delete", { world, runtime }, "end");
    await expect(runtime.destroy("end", world.declare("1"))).rejects.toThrow(
      "no longer holds",
    );

    expect(await runtime.state.get("a")).toEqual(atLoss.record);
    expect(atLoss.record).toBeDefined();
    await runtime.destroy("again", world.declare("1"));
    expect(await runtime.state.values()).toEqual([]);
    runtime.close();
  });

  it("a create with an unknown outcome is not looked up", async () => {
    const { world, runtime } = start();
    world.during.create = async () => {
      throw new ResourceCreationUnknownError("no reply");
    };
    expect((await runtime.deploy("first", world.declare("1"))).status).toBe(
      "suspended",
    );
    await runtime.leaseOf("first").release();
    world.calls.length = 0;
    runtime.advance(2_000);
    await expect(runtime.deploy("first", world.declare("1"))).rejects.toThrow(
      "no longer holds",
    );

    expect(world.calls).toEqual([]);
    expect(await runtime.state.get("a")).toMatchObject({
      lastOperation: "creating",
    });
    runtime.close();
  });
});

// The process stops after the execution released the hold, and before its
// result is recorded. The redelivery only replays what is done, so a lost
// lease does not stop it.
it.each([
  { workflow: "destroy" as const, label: "1" },
  { workflow: "deploy" as const, label: "2" },
])(
  "replays the writes of a finished $workflow whose lease is lost",
  async ({ workflow, label }) => {
    const world = createWorld();
    const runtime = createRuntime({
      registry: world.registry,
      crashAfterStep: {
        test: (key: string) => armed && key === "notation:hold:release",
      } as unknown as RegExp,
    });
    let armed = false;
    await runtime.deploy("first", world.declare("1"));
    armed = true;
    await expect(
      runtime[workflow]("last", world.declare(label)),
    ).rejects.toThrow("simulated process crash");
    await runtime.leaseOf("last").release();
    world.calls.length = 0;

    expect((await runtime[workflow]("last", world.declare(label))).status).toBe(
      "completed",
    );
    expect(world.calls).toEqual([]);
    runtime.close();
  },
);
