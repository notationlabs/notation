/**
 * Dates in params and outputs, through state and the durable runtime. The
 * provider returns a new Date object on each read, as an SDK that parses a
 * timestamp does, so only the instant stays the same.
 */
import * as v from "valibot";
import { resource, type BaseResource } from "../helpers/resources";
import { describe, expect, it } from "vitest";
import { createPlan } from "../../src/planner";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

type Live = { label: string; at: number; created: number };

function createWorld() {
  const live = new Map<string, Live>();
  const calls: string[] = [];
  const unreadable = new Set<string>();
  let clock = 1_000;
  const Stamped = resource({
    type: "test/dates/stamped",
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
      at: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: v.date(),
      },
      created: {
        propertyType: "computed",
        presence: "required",
        immutable: true,
        value: v.date(),
      },
    } as any)
    .defineOperations({
      create: async ({ name, label, at }: any) => {
        calls.push(`create ${name}`);
        live.set(name, { label, at: at.getTime(), created: clock++ });
      },
      read: async ({ name }: any) => {
        if (unreadable.has(name)) throw new Error(`cannot read ${name}`);
        const found = live.get(name)!;
        return {
          name,
          label: found.label,
          at: new Date(found.at),
          created: new Date(found.created),
        } as any;
      },
      update: async ({ name }: any, _patch: any, { label }: any) => {
        calls.push(`update ${name}`);
        live.get(name)!.label = label;
      },
      delete: async ({ name }: any) => {
        calls.push(`delete ${name}`);
        live.delete(name);
      },
    });
  const declare = (label: string, at: number): BaseResource[] => [
    new Stamped("stamped", {
      config: { name: "stamped", label, at: new Date(at) },
    }),
  ];
  return {
    live,
    calls,
    unreadable,
    declare,
    registry: createResourceRegistry([Stamped]),
  };
}

describe.each([{ driftDetection: false }, { driftDetection: true }])(
  "with drift detection $driftDetection",
  ({ driftDetection }) => {
    it("does nothing again for the same instants, and keeps them as Dates", async () => {
      const world = createWorld();
      const runtime = createRuntime({
        registry: world.registry,
        driftDetection,
      });
      await runtime.deploy("first", world.declare("a", 5));
      world.calls.length = 0;

      const { nodes } = await createPlan({
        resources: world.declare("a", 5),
        state: runtime.state,
        app: "shop",
        stage: "prod",
        registry: world.registry,
        driftDetection,
      });
      expect(nodes.find(({ id }) => id === "stamped")).toMatchObject({
        decision: "noop",
      });
      await runtime.deploy("second", world.declare("a", 5));
      expect(world.calls).toEqual([]);

      const record = await runtime.state.get("stamped");
      expect(record!.params.at).toBeInstanceOf(Date);
      expect(record!.output.created).toBeInstanceOf(Date);
      runtime.close();
    });

    it("updates the other params without failing on an unchanged immutable Date output", async () => {
      const world = createWorld();
      const runtime = createRuntime({
        registry: world.registry,
        driftDetection,
      });
      await runtime.deploy("first", world.declare("a", 5));
      world.calls.length = 0;

      await runtime.deploy("second", world.declare("b", 5));
      expect(world.calls).toEqual(["update stamped"]);
      expect((await runtime.state.get("stamped"))!.output.created).toEqual(
        new Date(1_000),
      );
      runtime.close();
    });

    it("replaces the resource when the immutable Date changes by a millisecond", async () => {
      const world = createWorld();
      const runtime = createRuntime({
        registry: world.registry,
        driftDetection,
      });
      await runtime.deploy("first", world.declare("a", 5));
      world.calls.length = 0;

      await runtime.deploy("second", world.declare("a", 6));
      expect(world.calls).toEqual(["delete stamped", "create stamped"]);
      expect((await runtime.state.get("stamped"))!.params.at).toEqual(
        new Date(6),
      );
      runtime.close();
    });
  },
);

it("replaces the resource when drift detection reads a changed immutable Date", async () => {
  const world = createWorld();
  const runtime = createRuntime({
    registry: world.registry,
    driftDetection: true,
  });
  await runtime.deploy("first", world.declare("a", 5));
  world.live.get("stamped")!.at = 7;
  world.calls.length = 0;

  await runtime.deploy("second", world.declare("a", 5));
  expect(world.calls).toEqual(["delete stamped", "create stamped"]);
  runtime.close();
});

describe("an update whose read failed", () => {
  async function withUnreadUpdate() {
    const world = createWorld();
    const runtime = createRuntime({ registry: world.registry });
    await runtime.deploy("first", world.declare("a", 5));
    world.unreadable.add("stamped");
    await expect(
      runtime.deploy("second", world.declare("b", 5)),
    ).rejects.toThrow("cannot read stamped");
    await runtime.abandon("second");
    expect(await runtime.state.get("stamped")).toMatchObject({
      needsRead: true,
    });
    world.unreadable.clear();
    world.calls.length = 0;
    return { world, runtime };
  }

  it("finishes when the read returns the same instant", async () => {
    const { world, runtime } = await withUnreadUpdate();
    await runtime.deploy("third", world.declare("b", 5));
    expect(world.calls).toEqual([]);
    const record = await runtime.state.get("stamped");
    expect(record!.needsRead).toBeUndefined();
    expect(record!.output.created).toEqual(new Date(1_000));
    runtime.close();
  });

  it("fails once when the read returns another instant, and records it", async () => {
    const { world, runtime } = await withUnreadUpdate();
    world.live.get("stamped")!.created = 2_000;
    await expect(
      runtime.deploy("third", world.declare("b", 5)),
    ).rejects.toThrow("The schema must not make this claim");
    await runtime.abandon("third");
    expect((await runtime.state.get("stamped"))!.output.created).toEqual(
      new Date(2_000),
    );
    await runtime.deploy("fourth", world.declare("b", 5));
    runtime.close();
  });
});
