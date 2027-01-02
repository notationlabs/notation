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
} from "../helpers/resources";
import { describe, expect, it } from "vitest";
import { resourceStateStore } from "../../src/durable/stores";
import { createPlan } from "../../src/planner";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

type Live = {
  label: string;
  from: string;
  sources: string[];
  arn: string;
  revision: string;
};

/**
 * `appId` is the ID of the resource that the tests call `app`. With
 * `protect`, a change of `from` replaces a resource, and every replace is
 * refused.
 */
function createWorld(appId = "app", { protect = false } = {}) {
  const live = new Map<string, Live>();
  const calls: string[] = [];
  /** The names whose read fails. */
  const unreadable = new Set<string>();
  /** Deploy reads a resource before an update too, and that read works. */
  const unreadableOnceUpdated = new Set<string>();
  /** Values that the read of a name returns in place of the real ones. */
  const replies = new Map<string, Record<string, unknown>>();
  /** How often each name was created. */
  const made = new Map<string, number>();
  const Item = resource({
    type: "test/unfinished/item",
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
      from: {
        propertyType: "param",
        presence: "optional",
        ...(protect ? { immutable: true } : {}),
        value: v.string(),
      },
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
      // Outputs with the names that deploy uses for the status of a read. The
      // provider returns them only if a test puts them in `replies`.
      ...Object.fromEntries(
        ["$unread", "unread", "outputs"].map((name) => [
          name,
          {
            propertyType: "computed",
            presence: "optional",
            value: v.string(),
          },
        ]),
      ),
    } as any)
    .defineOperations({
      rejectChange: (_previous: any, _desired: any, { replace }: any) =>
        protect && replace ? "it holds data" : undefined,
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
        return { name, ...found, ...replies.get(name) } as any;
      },
      update: async (
        { name }: any,
        _patch: any,
        { label, from = "", sources = [] }: any,
      ) => {
        calls.push(`update ${name}`);
        if (unreadableOnceUpdated.has(name)) unreadable.add(name);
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
    const target = new Item(appId, { config: { name: "app", label: app } });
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
    unreadableOnceUpdated,
    replies,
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
  world.unreadableOnceUpdated.add("app");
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

it("fails once when an incomplete read returned the changed immutable output first", async () => {
  const world = createWorld();
  const runtime = createRuntime({ registry: world.registry });
  await runtime.deploy("first", world.declare("1"));
  await runtime.deploy("second", world.declare("1"));
  world.live.get("app")!.arn = "arn:app:changed";
  world.replies.set("app", { revision: undefined });
  for (const id of ["third", "fourth"]) {
    await expect(runtime.deploy(id, world.declare("2"))).rejects.toThrow(
      "revision",
    );
    await runtime.abandon(id);
    expect(await runtime.state.get("app")).toMatchObject({
      needsRead: true,
      output: { arn: "arn:app:1" },
    });
  }

  world.replies.clear();
  await expect(runtime.deploy("fifth", world.declare("2"))).rejects.toThrow(
    "The schema must not make this claim",
  );
  await runtime.abandon("fifth");
  const record = await runtime.state.get("app");
  expect(record!.needsRead).toBeUndefined();
  expect(record!.output.arn).toBe("arn:app:changed");
  expect(world.live.get("p")!.sources).toEqual(["arn:app:1"]);
  await runtime.deploy("sixth", world.declare("2"));
  expect(world.live.get("p")!.sources).toEqual(["arn:app:changed"]);
  runtime.close();
});

describe("a protected reader that a change of the unread output would replace", () => {
  async function withProtectedReader() {
    const world = createWorld("app", { protect: true });
    const runtime = createRuntime({ registry: world.registry });
    await runtime.deploy("first", world.declare("1"));
    world.unreadable.add("app");
    await expect(runtime.deploy("second", world.declare("2"))).rejects.toThrow(
      "cannot read app",
    );
    await runtime.abandon("second");
    world.unreadable.clear();
    world.calls.length = 0;
    return { world, runtime };
  }

  it("is updated when the read finds that the output did not change", async () => {
    const { world, runtime } = await withProtectedReader();
    world.live.get("app")!.revision = "app-1";
    const { nodes } = await plan(world, runtime, world.declare("2", "new"));
    expect(nodes.find(({ id }) => id === "child")).toMatchObject({
      decision: "replace",
      replaceFields: [{ name: "from", known: false }],
    });
    await runtime.deploy("third", world.declare("2", "new"));

    expect([...world.calls].sort()).toEqual([
      "update child",
      "update other",
      "update p",
    ]);
    runtime.close();
  });

  it("is refused when the read finds that the output changed, and the other resources are deployed", async () => {
    const { world, runtime } = await withProtectedReader();
    await expect(
      runtime.deploy("third", world.declare("2", "new")),
    ).rejects.toThrow("child: it holds data");

    expect([...world.calls].sort()).toEqual(["update other", "update p"]);
    expect((await runtime.state.get("app"))!.needsRead).toBeUndefined();
    expect(world.live.get("child")!.from).toBe("app-1");
    await runtime.abandon("third");
    // Every value is known now, so deploy refuses before it changes anything.
    world.calls.length = 0;
    await expect(
      runtime.deploy("fourth", world.declare("2", "newer")),
    ).rejects.toThrow("child: it holds data");
    expect(world.calls).toEqual([]);
    runtime.close();
  });

  it("is refused before any change when the code replaces the unread resource", async () => {
    const { world, runtime } = await withProtectedReader();
    const resources = () => {
      const app = new world.Item("app", {
        config: { name: "app2", label: "2" },
      });
      const child = new world.Item("child", {
        config: { name: "child", label: "1", from: app.outputRef("revision") },
      });
      const other = new world.Item("other", {
        config: { name: "other", label: "new" },
      });
      return [app, child, other];
    };
    await expect(runtime.deploy("third", resources())).rejects.toThrow(
      "it holds data",
    );
    expect(world.calls).toEqual([]);
    runtime.close();
  });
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
  expect(byId.get("child")!.params!.from).toEqual(UNKNOWN_AFTER_APPLY);
  // An optional output that the record lacks is not known to be absent.
  expect(byId.get("note")!.params!.from).toEqual(UNKNOWN_AFTER_APPLY);
  expect(byId.get("p")!.params!.sources).toEqual([UNKNOWN_AFTER_APPLY]);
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

// Such a read succeeds, but it does not give every output that the schema
// requires.
const incomplete = [
  { name: "lacks a required output", reply: { revision: undefined } },
  { name: "lacks an immutable output", reply: { arn: undefined } },
];

describe.each(incomplete)("a read that $name", ({ reply }) => {
  it("does not finish an earlier read, so that no resource reads old or missing outputs", async () => {
    const { world, runtime } = await withUnreadUpdate();
    world.unreadable.clear();
    world.replies.set("app", reply);
    await expect(
      runtime.deploy("again", world.declare("2", "2")),
    ).rejects.toThrow();

    expect(world.calls).toEqual(["update other"]);
    expect(await runtime.state.get("app")).toMatchObject({ needsRead: true });
    await runtime.abandon("again");
    world.replies.clear();
    await runtime.deploy("finish", world.declare("2", "2"));
    expect((await runtime.state.get("app"))!.needsRead).toBeUndefined();
    expect(world.live.get("child")!.from).toBe("app-2");
    expect(world.live.get("p")!.sources).toEqual(["arn:app:1"]);
    expect(world.calls).not.toContain("update app");
    runtime.close();
  });

  it("does not finish an update, so that no resource reads old or missing outputs in the next deploy", async () => {
    const world = createWorld();
    const runtime = createRuntime({ registry: world.registry });
    await runtime.deploy("first", world.declare("1"));
    await runtime.deploy("second", world.declare("1"));
    world.replies.set("app", reply);
    for (const id of ["third", "fourth"]) {
      world.calls.length = 0;
      await expect(
        runtime.deploy(id, world.declare("2", id)),
      ).rejects.toThrow();
      await runtime.abandon(id);
      expect(world.calls).not.toContain("update child");
      expect(world.live.get("p")!.sources).toEqual(["arn:app:1"]);
    }
    world.replies.clear();
    world.calls.length = 0;
    await runtime.deploy("finish", world.declare("2"));
    expect(world.calls).not.toContain("update app");
    expect(world.live.get("child")!.from).toBe("app-2");
    expect(world.live.get("p")!.sources).toEqual(["arn:app:1"]);
    runtime.close();
  });
});

it("does not finish a create whose read lacks a required output, and does not create the resource again", async () => {
  const world = createWorld();
  const runtime = createRuntime({ registry: world.registry });
  world.replies.set("app", { revision: undefined });
  for (const id of ["first", "second"]) {
    await expect(runtime.deploy(id, world.declare("1"))).rejects.toThrow(
      "revision",
    );
    await runtime.abandon(id);
    expect(world.live.has("child")).toBe(false);
    expect(await runtime.state.get("app")).toMatchObject({
      lastOperation: "create",
      needsRead: true,
    });
  }
  world.replies.clear();
  await runtime.deploy("third", world.declare("1"));

  expect(world.calls.filter((call) => call === "create app")).toHaveLength(1);
  expect(world.live.get("child")!.from).toBe("app-1");
  runtime.close();
});

it.each(["$unread", "unread", "outputs"])(
  "reads the outputs of a resource that has an output named %s through ~state",
  async (name) => {
    const world = createWorld();
    const runtime = createRuntime({ registry: world.registry });
    world.replies.set("app", { [name]: "a valid value" });
    await runtime.deploy("first", world.declare("1"));
    expect((await runtime.state.get("app"))!.output).toMatchObject({
      [name]: "a valid value",
    });
    await runtime.deploy("second", world.declare("1"));
    expect(world.live.get("p")!.sources).toEqual(["arn:app:1"]);

    // A read that fails is still told apart from such an output.
    world.unreadable.add("app");
    await expect(runtime.deploy("third", world.declare("2"))).rejects.toThrow(
      "cannot read app",
    );
    await runtime.abandon("third");
    await expect(runtime.deploy("fourth", world.declare("2"))).rejects.toThrow(
      "is read from state, but deploy could not finish the read",
    );
    runtime.close();
  },
);

// Every object inherits a property with each of these names.
it.each(["constructor", "toString", "__proto__"])(
  "reads the outputs of a resource with the ID %s through ~state",
  async (id) => {
    const world = createWorld(id);
    const runtime = createRuntime({ registry: world.registry });
    await runtime.deploy("first", world.declare("1"));
    await runtime.deploy("second", world.declare("1"));
    expect(world.live.get("p")!.sources).toEqual(["arn:app:1"]);

    world.unreadable.add("app");
    await expect(runtime.deploy("third", world.declare("2"))).rejects.toThrow(
      "cannot read app",
    );
    await runtime.abandon("third");
    world.unreadable.clear();
    await runtime.deploy("fourth", world.declare("2"));
    expect(world.live.get("p")!.sources).toEqual(["arn:app:1"]);
    expect((await runtime.state.get(id))!.needsRead).toBeUndefined();
    runtime.close();
  },
);

it("checks an interrupted delete before reading a state reference", async () => {
  const world = createWorld();
  const runtime = createRuntime({ registry: world.registry });
  try {
    await runtime.deploy("first", world.declare("1"));
    const store = runtime.stores.store(
      resourceStateStore,
      runtime.state.storeId("app"),
    );
    const { state } = await store.get();
    await store.update(() => ({ ...state!, pendingDelete: true }));
    world.live.delete("app");
    const { nodes } = await plan(world, runtime, world.declare("1"));
    expect(nodes.find(({ id }) => id === "p")!.params!.sources).toEqual([
      UNKNOWN_AFTER_APPLY,
    ]);
    expect(nodes.find(({ id }) => id === "child")!.params!.from).toEqual(
      UNKNOWN_AFTER_APPLY,
    );
    await runtime.nextProcess("again", world.declare("1"));
    expect(world.live.get("p")!.sources).toEqual([]);
    expect(world.live.get("app")!.arn).toBe("arn:app:2");
    expect((await runtime.state.get("app"))!.pendingDelete).toBeFalsy();
  } finally {
    runtime.close();
  }
});
