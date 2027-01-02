/**
 * Someone changes a setting outside deploy, and the code changes another one.
 * Plan shows what the update sets back, with the live value.
 */
import { resource, ResourceNotFoundError } from "../helpers/resources";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { createPlan } from "../../src/planner";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

type Params = Record<string, unknown>;

function createWorld() {
  const world = {
    live: undefined as Params | undefined,
    calls: [] as string[],
    unreadable: false,
    failAfterUpdate: false,
    failUpdate: false,
  };
  const optional = (value: any) => ({
    propertyType: "param",
    presence: "optional",
    value,
  });
  const Ruleset = resource<any>({
    type: "test/undone/Ruleset",
    provider: "test",
    deletes: false,
  })
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        value: v.string(),
      },
      zone: { ...optional(v.string()), immutable: true },
      note: optional(v.string()),
      rules: optional(v.array(v.string())),
      unread: optional(v.string()),
    } as any)
    .defineOperations({
      create: async (params: Params) => {
        world.calls.push("create");
        world.live = { ...params };
      },
      read: async () => {
        world.calls.push("read");
        if (world.unreadable) throw new Error("cannot read");
        if (!world.live) throw new ResourceNotFoundError("gone");
        const { unread, ...read } = world.live;
        return read;
      },
      update: async (_key: unknown, patch: Params, params: Params) => {
        world.calls.push(`update ${Object.keys(patch).sort()}`);
        if (world.failUpdate) throw new Error("the update stopped");
        if (world.failAfterUpdate) world.unreadable = true;
        world.failAfterUpdate = false;
        world.live = { ...params };
      },
      delete: async () => void world.calls.push("delete"),
    } as any) as any;
  const registry = createResourceRegistry([Ruleset]);
  const options = { registry, driftDetection: true };
  const runtime = createRuntime(options as any);
  const base = { name: "main", zone: "a", note: "1", rules: ["x"] };
  const declare = (params: Params) => [
    new Ruleset("main", { config: { ...base, ...params } }),
  ];
  let deploys = 0;
  /** Stops a deploy between its update and the read after it. */
  const stopAfterUpdate = async (params: Params) => {
    world.failAfterUpdate = true;
    const id = `deploy-${++deploys}`;
    await expect(runtime.deploy(id, declare(params))).rejects.toThrow(
      "cannot read",
    );
    await runtime.abandon(id);
    world.unreadable = false;
    expect(await runtime.state.get("main")).toMatchObject({ needsRead: true });
    world.calls.length = 0;
  };
  return Object.assign(world, {
    stopAfterUpdate,
    abandonLast: () => runtime.abandon(`deploy-${deploys}`),
    deploy: (params: Params = {}, driftDetection = true) => {
      // The runtime reads the option at the start of each deploy.
      options.driftDetection = driftDetection;
      return runtime.deploy(`deploy-${++deploys}`, declare(params));
    },
    plan: async (params: Params = {}, driftDetection = true) => {
      const { nodes } = await createPlan({
        resources: declare(params),
        state: runtime.state,
        app: "shop",
        stage: "prod",
        registry,
        driftDetection,
      });
      return nodes[0]!;
    },
  });
}

it("shows a setting that the update sets back, next to the change in the code", async () => {
  const world = createWorld();
  await world.deploy();
  world.live!.rules = ["x", "added outside"];
  world.calls.length = 0;

  const node = await world.plan({ note: "2" });
  expect(node.decision).toBe("drift-update");
  expect(node.changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: "note", beforeFrom: "state" }),
      expect.objectContaining({ beforeFrom: "cloud" }),
    ]),
  );
  expect(JSON.stringify(node.changes)).toContain("added outside");
  expect(world.calls).toEqual(["read"]);

  world.calls.length = 0;
  await world.deploy({ note: "2" });
  expect(world.calls).toEqual(["read", "update note,rules", "read"]);
  expect(world.live!.rules).toEqual(["x"]);
});

it("shows the live value of a setting that changed in the code and outside", async () => {
  const world = createWorld();
  await world.deploy();
  world.live!.note = "outside";

  const node = await world.plan({ note: "2" });
  expect(node.changes).toEqual([
    expect.objectContaining({
      field: "note",
      beforeFrom: "cloud",
      before: "outside",
      after: "2",
    }),
  ]);
});

it("plans a plain update when nobody changed the resource outside", async () => {
  const world = createWorld();
  await world.deploy();
  expect((await world.plan({ note: "2" })).decision).toBe("update");
  expect((await world.plan({ unread: "2" })).decision).toBe("update");
});

it("doesn't read before an update without drift detection", async () => {
  const world = createWorld();
  await world.deploy();
  world.calls.length = 0;
  expect((await world.plan({ note: "2" }, false)).decision).toBe("update");
  expect(world.calls).toEqual([]);
});

it("leaves a changed fixed setting to the next deploy", async () => {
  const world = createWorld();
  await world.deploy();
  world.live!.zone = "b";
  expect((await world.plan({ note: "2" })).decision).toBe("update");
});

it("creates a resource again that someone deleted, when its code changed too", async () => {
  const world = createWorld();
  await world.deploy();
  world.live = undefined;
  expect((await world.plan({ note: "2" })).decision).toBe("drift-recreate");
  await world.deploy({ note: "2" });
  expect(world.live).toMatchObject({ note: "2" });
});

describe("a change made outside after a deploy that stopped before its read", () => {
  async function start() {
    const world = createWorld();
    await world.deploy();
    await world.stopAfterUpdate({ note: "2" });
    world.live!.rules = ["x", "added outside"];
    return world;
  }

  it("is shown by the plan when the code stays the same", async () => {
    const world = await start();
    const node = await world.plan({ note: "2" });
    expect(node.decision).toBe("drift-update");
    expect(JSON.stringify(node.changes)).toContain("added outside");
  });

  it("is shown by the plan when the code changes another setting", async () => {
    const world = await start();
    const node = await world.plan({ note: "3" });
    expect(node.decision).toBe("drift-update");
    expect(JSON.stringify(node.changes)).toContain("added outside");
  });

  it("is part of the update that the next deploy makes", async () => {
    const world = await start();
    await world.deploy({ note: "3" });
    expect(world.calls).toContain("update note,rules");
  });

  it("is still shown after a deploy that finished the read without drift detection", async () => {
    const world = await start();
    await world.deploy({ note: "2" }, false);
    expect(world.live!.rules).toContain("added outside");
    for (const note of ["2", "3"]) {
      const node = await world.plan({ note });
      expect(JSON.stringify(node.changes)).toContain("added outside");
    }
  });
});

describe("when the read before an update fails", () => {
  it("doesn't change the resource", async () => {
    const world = createWorld();
    await world.deploy();
    world.calls.length = 0;
    world.unreadable = true;
    await expect(world.plan({ note: "2" })).rejects.toThrow("cannot read");
    await expect(world.deploy({ note: "2" })).rejects.toThrow("cannot read");
    expect(world.calls).not.toContain("update note");
  });

  it("updates it anyway after an update that stopped halfway, as only that may repair it", async () => {
    const world = createWorld();
    await world.deploy();
    world.failUpdate = true;
    await expect(world.deploy({ note: "2" })).rejects.toThrow("stopped");
    await world.abandonLast();
    world.failUpdate = false;
    world.unreadable = true;
    world.calls.length = 0;
    expect((await world.plan({ note: "2" })).decision).toBe("update");
    // The read after the update fails too.
    await expect(world.deploy({ note: "2" })).rejects.toThrow("cannot read");
    expect(world.calls).toContain("update note");
  });
});
