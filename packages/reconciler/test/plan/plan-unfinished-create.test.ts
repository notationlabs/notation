/**
 * Plans of a resource whose create an earlier deploy did not finish. If that
 * create made the resource, deploy takes it over as the earlier code
 * declared it. If the code has changed since in a way that forces a replace,
 * deploy then deletes the resource, so plan must show that as possible.
 */
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "../helpers/resources";
import { describe, expect, it } from "vitest";
import { createPlan } from "../../src/planner";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

type Config = { name: string; label?: string; region?: string };

type WorldOptions = {
  /** Whether the class has an update. */
  canUpdate?: boolean;
  /** Who gives the resource its key. `find` matches on the name. */
  key?: "name" | "provider" | "provider, with find";
  protect?: boolean;
};

function createWorld({
  canUpdate = true,
  key = "name",
  protect = false,
}: WorldOptions = {}) {
  const live = new Map<string, Config>();
  const calls: string[] = [];
  const assigned = key !== "name";
  const nameOf = (given: any): string =>
    assigned ? given.id.slice("id:".length) : given.name;
  const Item = resource({
    type: "test/recovered/item",
    deletes: false,
    provider: "test",
  })
    // Cast, as a resource without API types accepts no named key.
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        ...(assigned ? { immutable: true } : { primaryKey: true }),
        value: v.string(),
      },
      label: { propertyType: "param", presence: "optional", value: v.string() },
      region: {
        propertyType: "param",
        presence: "optional",
        immutable: true,
        value: v.string(),
      },
      id: {
        propertyType: "computed",
        presence: "required",
        ...(assigned ? { primaryKey: true } : {}),
        value: v.string(),
      },
    } as any)
    .defineOperations({
      rejectChange: (_previous: any, _desired: any, { replace }: any) =>
        protect && replace ? "it holds data" : undefined,
      create: async (params: any) => {
        calls.push(`create ${params.name}`);
        live.set(params.name, { ...params });
        return (assigned ? { id: `id:${params.name}` } : undefined) as any;
      },
      read: async (given: any) => {
        const name = nameOf(given);
        const found = live.get(name);
        if (!found) throw new ResourceNotFoundError(name);
        return { ...found, id: `id:${name}` } as any;
      },
      ...(key === "provider, with find"
        ? {
            find: async ({ name }: any) => {
              if (!live.has(name)) throw new ResourceNotFoundError(name);
              return { id: `id:${name}` } as any;
            },
          }
        : {}),
      ...(canUpdate
        ? {
            update: async (given: any, _patch: any, { label }: any) => {
              calls.push(`update ${nameOf(given)}`);
              live.get(nameOf(given))!.label = label;
            },
          }
        : {}),
      delete: async (given: any) => {
        calls.push(`delete ${nameOf(given)}`);
        live.delete(nameOf(given));
      },
    } as any);
  const declare = (config: Config) => [new Item("a", { config } as any)];
  return { live, calls, declare, registry: createResourceRegistry([Item]) };
}

/** Deploys `first` up to a crash in its create, and plans `next`. */
async function planAfterCrash(
  options: WorldOptions,
  first: Config,
  next: Config,
) {
  const world = createWorld(options);
  const runtime = createRuntime({
    registry: world.registry,
    crashBeforeSettle: "notation:create:first:a:0",
  });
  await expect(runtime.deploy("first", world.declare(first))).rejects.toThrow(
    "simulated process crash",
  );
  await runtime.abandon("first");
  const { nodes } = await createPlan({
    resources: world.declare(next),
    state: runtime.state,
    app: "shop",
    stage: "prod",
    registry: world.registry,
  });
  world.calls.length = 0;
  return { world, runtime, node: nodes[0]! };
}

describe("a create that an earlier deploy did not finish", () => {
  it.each<{
    change: string;
    options: WorldOptions;
    first: Config;
    next: Config;
    field: string;
  }>([
    {
      change: "the key",
      options: {},
      first: { name: "before" },
      next: { name: "after" },
      field: "name",
    },
    {
      change: "an immutable param",
      options: {},
      first: { name: "same", region: "eu" },
      next: { name: "same", region: "us" },
      field: "region",
    },
    {
      change: "a param of a class with no update",
      options: { canUpdate: false },
      first: { name: "same", label: "1" },
      next: { name: "same", label: "2" },
      field: "label",
    },
    {
      change: "a param that find matches on",
      options: { key: "provider, with find" },
      first: { name: "before" },
      next: { name: "after" },
      field: "name",
    },
  ])(
    "is planned as a possible replace when the code changes $change",
    async ({ options, first, next, field }) => {
      const { world, runtime, node } = await planAfterCrash(
        options,
        first,
        next,
      );

      expect(node).toMatchObject({
        decision: "replace",
        replaceFields: [{ name: field, known: false }],
        replaceOrder: "delete-first",
        mayTakeOver: true,
      });
      await runtime.nextProcess("second", world.declare(next));
      expect(world.calls).toEqual([
        `delete ${first.name}`,
        `create ${next.name}`,
      ]);
      await runtime.destroy("end", world.declare(next));
      expect(world.live.size).toBe(0);
      expect(await runtime.state.values()).toEqual([]);
      runtime.close();
    },
  );

  it("is planned the same when the create made nothing, and deploy only creates", async () => {
    const { world, runtime, node } = await planAfterCrash(
      {},
      { name: "before" },
      { name: "after" },
    );
    world.live.clear();

    expect(node).toMatchObject({ decision: "replace", mayTakeOver: true });
    await runtime.nextProcess("second", world.declare({ name: "after" }));
    expect(world.calls).toEqual(["create after"]);
    runtime.close();
  });

  it.each([{ label: "1" }, { label: "2" }])(
    "is planned as a create when no change forces a replace, label $label",
    async ({ label }) => {
      const { world, runtime, node } = await planAfterCrash(
        {},
        { name: "same", label: "1" },
        { name: "same", label },
      );

      expect(node).toMatchObject({ decision: "create", mayTakeOver: true });
      expect(node.replaceFields).toBeUndefined();
      await runtime.nextProcess(
        "second",
        world.declare({ name: "same", label }),
      );
      expect(world.calls).toEqual(label === "1" ? [] : ["update same"]);
      runtime.close();
    },
  );

  it("is planned as a create when deploy cannot look it up, and deploy deletes nothing", async () => {
    const { world, runtime, node } = await planAfterCrash(
      { key: "provider" },
      { name: "before" },
      { name: "after" },
    );

    expect(node).toMatchObject({ decision: "create", mayTakeOver: true });
    await runtime
      .nextProcess("second", world.declare({ name: "after" }))
      .catch(() => {});
    expect(world.calls).not.toContain("delete before");
    runtime.close();
  });

  it("is not refused by plan for a protected resource, and deploy refuses before the delete", async () => {
    const { world, runtime, node } = await planAfterCrash(
      { protect: true },
      { name: "before" },
      { name: "after" },
    );

    expect(node).toMatchObject({ decision: "replace", mayTakeOver: true });
    await expect(
      runtime.nextProcess("second", world.declare({ name: "after" })),
    ).rejects.toThrow("it holds data");
    expect(world.calls).toEqual([]);
    expect(world.live.has("before")).toBe(true);
    runtime.close();
  });
});
