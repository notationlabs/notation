/**
 * A create or update that the provider accepted, and whose read then failed.
 * Its record has `needsRead`. No resource may use its outputs until a read
 * succeeds, and the mutation is never repeated only to get them.
 *
 * `p` reads `app`'s output from its record, through `~state`. `app` depends on
 * `p`, so its decide node comes after `p`.
 */
import * as v from "valibot";
import {
  UNKNOWN_AFTER_APPLY,
  resource,
  ResourceNotFoundError,
  type BaseResource,
} from "@notation/resource";
import { describe, expect, it } from "vitest";
import { createPlan } from "../src/planner";
import { createResourceRegistry } from "../src/resource-registry";
import { createRuntime } from "./credentials-runtime";

type Live = {
  label: string;
  from: string;
  sources: string[];
  arn: string;
  revision: string;
};

function createWorld() {
  const live = new Map<string, Live>();
  const calls: string[] = [];
  /** The names whose read fails. */
  const unreadable = new Set<string>();
  /** How often each name was created. */
  const made = new Map<string, number>();
  const Item = resource({ type: "test/unfinished/item", provider: "test" })
    // Cast, as a resource without API types accepts no named key.
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        value: v.string(),
      },
      label: { propertyType: "param", presence: "required", value: v.string() },
      from: { propertyType: "param", presence: "optional", value: v.string() },
      sources: {
        propertyType: "param",
        presence: "optional",
        value: v.array(v.string()),
        collect: (items: string[][]) =>
          items.flat().filter((item) => item !== undefined),
      },
      arn: {
        propertyType: "computed",
        presence: "required",
        immutable: true,
        value: v.string(),
      },
      // The provider never returns it.
      note: {
        propertyType: "computed",
        presence: "optional",
        value: v.string(),
      },
      revision: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
    } as any)
    .defineOperations({
      create: async ({ name, label, from = "", sources = [] }: any) => {
        calls.push(`create ${name}`);
        made.set(name, (made.get(name) ?? 0) + 1);
        live.set(name, {
          label,
          from,
          sources,
          arn: `arn:${name}:${made.get(name)}`,
          revision: `${name}-${label}`,
        });
      },
      read: async ({ name }: any) => {
        if (unreadable.has(name)) throw new Error(`cannot read ${name}`);
        const found = live.get(name);
        if (!found) throw new ResourceNotFoundError(`${name} is gone`);
        return { name, ...found } as any;
      },
      update: async (
        { name }: any,
        _patch: any,
        { label, from = "", sources = [] }: any,
      ) => {
        calls.push(`update ${name}`);
        Object.assign(live.get(name)!, {
          label,
          from,
          sources,
          revision: `${name}-${label}`,
        });
      },
      delete: async ({ name }: any) => {
        calls.push(`delete ${name}`);
        live.delete(name);
      },
    });
  /** The code, with the labels of `app` and of the other resources. */
  const declare = (app: string, others = "1"): BaseResource[] => {
    const p = new Item("p", { config: { name: "p", label: others } });
    const target = new Item("app", { config: { name: "app", label: app } });
    target.dependOn(p);
    p.contribute({ sources: [target["~state"].outputRef("arn")] });
    const child = new Item("child", {
      config: {
        name: "child",
        label: others,
        from: target.outputRef("revision"),
      },
    });
    const other = new Item("other", {
      config: { name: "other", label: others },
    });
    return [p, target, child, other];
  };
  return {
    Item,
    live,
    calls,
    unreadable,
    declare,
    registry: createResourceRegistry([Item]),
  };
}

const plan = (
  world: ReturnType<typeof createWorld>,
  runtime: ReturnType<typeof createRuntime>,
  resources: BaseResource[],
) =>
  createPlan({
    resources,
    state: runtime.state,
    app: "shop",
    stage: "prod",
    registry: world.registry,
    driftDetection: false,
  });

/**
 * Deploys the code twice, so that `p` holds app's arn, and then a version
 * that updates `app`, whose read fails.
 */
async function withUnreadUpdate(options: { driftDetection?: boolean } = {}) {
  const world = createWorld();
  const runtime = createRuntime({ registry: world.registry, ...options });
  await runtime.deploy("first", world.declare("1"));
  await runtime.deploy("second", world.declare("1"));
  expect(world.live.get("p")!.sources).toEqual(["arn:app:1"]);
  world.unreadable.add("app");
  await expect(runtime.deploy("third", world.declare("2"))).rejects.toThrow(
    "cannot read app",
  );
  await runtime.abandon("third");
  expect(await runtime.state.get("app")).toMatchObject({
    needsRead: true,
    params: { label: "2" },
  });
  world.calls.length = 0;
  return { world, runtime };
}

describe.each([{ driftDetection: false }, { driftDetection: true }])(
  "an accepted update whose read failed, with drift detection $driftDetection",
  (options) => {
    it("blocks every reader of its outputs while the read fails, and no other resource", async () => {
      const { world, runtime } = await withUnreadUpdate(options);

      for (const id of ["again", "later"]) {
        const error = await runtime
          .deploy(id, world.declare("2", id))
          .catch((error: unknown) => error as Error);
        expect(String(error)).toContain("is read from state, but deploy");
        expect(String(error)).toContain("cannot read app");
        // `app` waits for `p`, and `child` for `app`.
        expect(error).toMatchObject({
          failed: [{ resourceId: "p" }],
          blocked: [{ resourceId: "app" }, { resourceId: "child" }],
        });
        expect(world.calls.splice(0)).toEqual(["update other"]);
        expect(await runtime.state.get("app")).toMatchObject({
          needsRead: true,
        });
        await runtime.abandon(id);
      }
      runtime.close();
    });

    it("gives its outputs to the readers in the deploy in which the read succeeds, without another update", async () => {
      const { world, runtime } = await withUnreadUpdate(options);
      // The revision that the update made is not the one that was recorded.
      world.live.get("app")!.revision = "app-later";
      world.unreadable.clear();
      await runtime.deploy("again", world.declare("2"));

      expect(world.calls).toEqual(["update child"]);
      expect(world.live.get("child")!.from).toBe("app-later");
      expect(world.live.get("p")!.sources).toEqual(["arn:app:1"]);
      const record = await runtime.state.get("app");
      expect(record!.needsRead).toBeUndefined();
      expect(record!.output.revision).toBe("app-later");
      world.calls.length = 0;
      await runtime.deploy("quiet", world.declare("2"));
      expect(world.calls).toEqual([]);
      runtime.close();
    });

    it("creates it again when the read finds it gone", async () => {
      const { world, runtime } = await withUnreadUpdate(options);
      world.unreadable.clear();
      world.live.delete("app");
      await runtime.deploy("again", world.declare("2"));

      expect(world.calls).toContain("create app");
      expect(world.live.get("child")!.from).toBe("app-2");
      await runtime.deploy("next", world.declare("2"));
      expect(world.live.get("p")!.sources).toEqual([
        world.live.get("app")!.arn,
      ]);
      runtime.close();
    });
  },
);

it("fails once when the read of an update finds that an immutable output changed, and records the new value", async () => {
  const { world, runtime } = await withUnreadUpdate();
  world.unreadable.clear();
  world.live.get("app")!.arn = "arn:app:changed";
  await expect(runtime.deploy("again", world.declare("2"))).rejects.toThrow(
    "The schema must not make this claim",
  );
  await runtime.abandon("again");

  const record = await runtime.state.get("app");
  expect(record!.needsRead).toBeUndefined();
  expect(record!.output.arn).toBe("arn:app:changed");
  runtime.close();
});

it("plans the readers with unknown outputs, and reads nothing from the old record", async () => {
  const { world, runtime } = await withUnreadUpdate();
  const resources = world.declare("2");
  const note = new world.Item("note", {
    config: {
      name: "note",
      label: "1",
      from: (resources[1] as any).outputRef("note"),
    },
  });
  const { nodes } = await plan(world, runtime, [...resources, note]);
  const byId = new Map(nodes.map((node) => [node.id, node]));

  expect(byId.get("app")).toMatchObject({ decision: "noop" });
  expect(byId.get("child")!.params.from).toEqual(UNKNOWN_AFTER_APPLY);
  // An optional output that the record lacks is not known to be absent.
  expect(byId.get("note")!.params.from).toEqual(UNKNOWN_AFTER_APPLY);
  expect(byId.get("p")!.params.sources).toEqual([UNKNOWN_AFTER_APPLY]);
  expect(byId.get("other")).toMatchObject({ decision: "noop" });
  expect(world.calls).toEqual([]);
  expect(await runtime.state.get("app")).toMatchObject({ needsRead: true });
  runtime.close();
});

it("destroys it by its known key while its read fails", async () => {
  const { world, runtime } = await withUnreadUpdate();
  await runtime.destroy("end", world.declare("2"));

  expect([...world.live.keys()]).toEqual([]);
  expect(await runtime.state.values()).toEqual([]);
  runtime.close();
});

it("does not repair drift in the deploy that finishes the read, with drift detection off", async () => {
  const world = createWorld();
  const runtime = createRuntime({ registry: world.registry });
  await runtime.deploy("first", world.declare("1"));
  // No ~state ref reads `other`, so its decide node finishes the read.
  world.unreadable.add("other");
  await expect(
    runtime.deploy("second", world.declare("1", "2")),
  ).rejects.toThrow("cannot read other");
  await runtime.abandon("second");
  world.unreadable.clear();
  world.live.get("other")!.label = "changed by hand";
  world.calls.length = 0;
  await runtime.deploy("third", world.declare("1", "2"));

  expect((await runtime.state.get("other"))!.needsRead).toBeUndefined();
  expect(world.calls).not.toContain("update other");
  expect(world.live.get("other")!.label).toBe("changed by hand");
  runtime.close();
});

it.each([
  "notation:unfinished:app:read:remote:attempt:0",
  "state:persist:app:observed:unfinished",
])(
  "finishes the read in the redelivery of a deploy that crashes after %s",
  async (crashAfterStep) => {
    const world = createWorld();
    const runtime = createRuntime({ registry: world.registry, crashAfterStep });
    await runtime.deploy("first", world.declare("1"));
    await runtime.deploy("second", world.declare("1"));
    world.unreadable.add("app");
    await expect(runtime.deploy("third", world.declare("2"))).rejects.toThrow(
      "cannot read app",
    );
    await runtime.abandon("third");
    world.unreadable.clear();
    world.calls.length = 0;
    await expect(runtime.deploy("again", world.declare("2"))).rejects.toThrow(
      "simulated process crash",
    );
    await runtime.abandon("again");
    await runtime.deploy("again", world.declare("2"));

    expect(world.calls).toEqual(["update child"]);
    expect((await runtime.state.get("app"))!.needsRead).toBeUndefined();
    runtime.close();
  },
);
