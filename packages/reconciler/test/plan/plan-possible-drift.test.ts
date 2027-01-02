/**
 * Deploy reads a resource for drift when it finds no change to it. Plan
 * cannot know that when the resource takes an output that an update of
 * another resource may change. If the resource has drift that only a replace
 * can repair, plan must show the replace as possible.
 *
 * In each scenario, the label of `a` changes, `b` takes the revision of `a`
 * in its label, which an update can change, and `c` takes the arn of `b` in
 * a param that forces a replace.
 */
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "../helpers/resources";
import { expect, it } from "vitest";
import { clearHeldCredentials } from "../../src/credentials";
import { createPlan } from "../../src/planner";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

type Live = {
  label: string;
  from: string;
  revision: string;
  arn: string;
};

function createWorld({ moves = false, refuses = false } = {}) {
  const live = new Map<string, Live>();
  const calls: string[] = [];
  const reads: string[] = [];
  let made = 0;
  let issued = 0;
  const Item = resource({
    type: "test/possible-drift/item",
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
      secret: {
        propertyType: "param",
        presence: "optional",
        sensitive: true,
        value: v.string(),
      },
      from: {
        propertyType: "param",
        presence: "optional",
        immutable: true,
        ...(refuses && { rejectReplace: () => "Keep it." }),
        value: v.string(),
      },
      links: {
        propertyType: "param",
        presence: "optional",
        value: v.array(v.string()),
        collect: (items: string[][]) => items.flat(),
      },
      revision: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
      arn: {
        propertyType: "computed",
        presence: "required",
        immutable: true,
        value: v.string(),
      },
    } as any)
    .defineOperations({
      create: async ({ name, label, from = "" }: any) => {
        calls.push(`create ${name}`);
        made += 1;
        live.set(name, { label, from, revision: "r1", arn: `arn:${made}` });
      },
      read: async ({ name }: any) => {
        reads.push(name);
        const found = live.get(name);
        if (!found) throw new ResourceNotFoundError(`${name} is gone`);
        return { name, ...found } as any;
      },
      update: async ({ name }: any, _patch: any, { label }: any) => {
        calls.push(`update ${name}`);
        const item = live.get(name);
        if (!item) throw new Error(`${name} does not exist`);
        item.label = label;
        if (moves) item.revision = `${item.revision}+`;
      },
      delete: async ({ name }: any) => {
        calls.push(`delete ${name}`);
        live.delete(name);
      },
    } as any);
  const Token = resource<any>({
    type: "test/possible-drift/token",
    deletes: false,
    provider: "test",
  })
    .defineSchema({
      id: {
        propertyType: "computed",
        presence: "required",
        primaryKey: true,
        value: v.string(),
      },
      Value: { propertyType: "credential", value: v.string() },
    } as any)
    .defineOperations({
      create: async () => ({ id: "t", Value: `value-${(issued += 1)}` }),
      rotate: {
        Value: async () => {
          calls.push("rotate token");
          return `value-${(issued += 1)}`;
        },
      },
      delete: async () => {},
    } as any);

  type Options = {
    name?: string;
    /** The label of `b`, in place of the revision of `a`. */
    label?: string;
  };
  const declare = (label: string, options: Options = {}) => {
    const a: any = new Item("a", {
      config: { name: options.name ?? "a", label } as any,
    });
    const b: any = new Item("b", {
      config: {
        name: "b",
        label: options.label ?? a.outputRef("revision"),
        from: "constant",
      } as any,
    });
    const c = new Item("c", {
      config: { name: "c", label: "1", from: b.outputRef("arn") } as any,
    });
    return [a, b, c];
  };
  return {
    Item,
    Token,
    live,
    calls,
    reads,
    declare,
    registry: createResourceRegistry([Item, Token]),
  };
}

type World = ReturnType<typeof createWorld>;
type Declared = ReturnType<World["declare"]>;

/** Plans the code and deploys it. Returns the nodes of the plan by ID. */
async function planAndDeploy(
  world: World,
  runtime: ReturnType<typeof createRuntime>,
  declare: () => Declared,
  { driftDetection = true } = {},
) {
  world.reads.length = world.calls.length = 0;
  const { nodes } = await createPlan({
    resources: declare(),
    state: runtime.state,
    app: "shop",
    stage: "prod",
    registry: world.registry,
    driftDetection,
  });
  expect(world.calls).toEqual([]);
  const planReads = [...world.reads];
  await runtime.deploy("next", declare());
  return {
    nodes: Object.fromEntries(nodes.map((node) => [node.id, node])),
    planReads,
    calls: [...world.calls],
  };
}

const start = async (options: {
  moves?: boolean;
  driftDetection?: boolean;
}) => {
  const world = createWorld(options);
  const runtime = createRuntime({
    registry: world.registry,
    driftDetection: options.driftDetection ?? true,
  });
  await runtime.deploy("initial", world.declare("1"));
  return { world, runtime };
};

it.each([
  {
    moves: false,
    deployed: ["update a", "delete b", "create b", "delete c", "create c"],
  },
  // The update of `b` does not repair the drift. The next plan shows it.
  { moves: true, deployed: ["update a", "update b"] },
])(
  "shows a replace because of drift as possible, when the update moves the revision: $moves",
  async ({ moves, deployed }) => {
    const { world, runtime } = await start({ moves });
    world.live.get("b")!.from = "changed";
    const { nodes, calls } = await planAndDeploy(world, runtime, () =>
      world.declare("2"),
    );

    expect(nodes.a).toMatchObject({ decision: "update" });
    expect(nodes.b).toMatchObject({
      decision: "drift-replace",
      changes: [
        {
          field: "label",
          before: "r1",
          after: { $unknown: "after-apply" },
          beforeFrom: "state",
        },
        {
          field: "from",
          before: "changed",
          after: "constant",
          beforeFrom: "cloud",
        },
      ],
      replaceFields: [{ name: "from", known: false }],
      replaceOrder: "delete-first",
      diff: {
        updated: { from: "constant", label: { $unknown: "after-apply" } },
      },
    });
    expect(nodes.c).toMatchObject({
      decision: "replace",
      replaceFields: [{ name: "from", known: false }],
    });
    expect(calls).toEqual(deployed);
    runtime.close();
  },
);

it("shows it when the other resource is replaced and gets the same revision", async () => {
  const { world, runtime } = await start({});
  world.live.get("b")!.from = "changed";
  const { nodes, calls } = await planAndDeploy(world, runtime, () =>
    world.declare("1", { name: "a2" }),
  );

  expect(nodes.a).toMatchObject({ decision: "replace" });
  expect(nodes.b).toMatchObject({
    decision: "drift-replace",
    replaceFields: [{ name: "from", known: false }],
  });
  expect(calls).toContain("delete b");
  runtime.close();
});

it("leaves drift that needs a replace to the next deploy when a known change makes the update certain", async () => {
  const { world, runtime } = await start({});
  world.live.get("b")!.from = "changed";
  const { nodes, planReads, calls } = await planAndDeploy(world, runtime, () =>
    world.declare("2", { label: "new" }),
  );

  expect(nodes.b).toMatchObject({ decision: "update" });
  expect(nodes.c).toMatchObject({ decision: "noop" });
  expect(planReads).toEqual(["a", "b", "c"]);
  expect(calls).toEqual(["update a", "update b"]);
  runtime.close();
});

it("plans an update when there is no drift, or when drift detection is off", async () => {
  for (const driftDetection of [true, false]) {
    const { world, runtime } = await start({ driftDetection });
    if (!driftDetection) world.live.get("b")!.from = "changed";
    const { nodes, calls } = await planAndDeploy(
      world,
      runtime,
      () => world.declare("2"),
      { driftDetection },
    );

    expect(nodes.b).toMatchObject({ decision: "update" });
    expect(nodes.c).toMatchObject({ decision: "noop" });
    expect(calls).toEqual(["update a"]);
    runtime.close();
  }
});

it("shows that a resource that is gone is created again", async () => {
  const { world, runtime } = await start({});
  world.live.delete("b");
  const { nodes, calls } = await planAndDeploy(world, runtime, () =>
    world.declare("2"),
  );

  expect(nodes.b).toMatchObject({ decision: "drift-recreate" });
  expect(calls).toContain("create b");
  runtime.close();
});

// `p` takes a contribution that reads `m`, and `m` takes the arn of `p` in a
// param that forces a replace, so `p` is the placeholder of their cycle.
// Deploy reads a placeholder before the rest of its cycle, whatever it
// decides for it.
it.each([
  {
    drift: "a param that forces a replace",
    expected: { p: "drift-replace", m: "replace" },
    deployed: ["delete p", "create p", "delete m", "create m", "update p"],
  },
  {
    drift: "a gone resource",
    expected: { p: "drift-recreate", m: "replace" },
    deployed: ["create p", "delete m", "create m", "update p"],
  },
  {
    drift: "none",
    expected: { p: "update", m: "noop" },
    deployed: ["update p"],
  },
])(
  "shows what drift of a cycle's placeholder does beside a known update: $drift",
  async ({ drift, expected, deployed }) => {
    const { Item, ...world } = createWorld();
    const runtime = createRuntime({
      registry: world.registry,
      driftDetection: true,
    });
    const declare = (label: string) => {
      const p: any = new Item("p", {
        config: { name: "p", label, from: "constant" } as any,
      });
      const m: any = new Item("m", {
        config: { name: "m", label: "1", from: p.outputRef("arn") } as any,
      });
      p.contribute({ links: [m.outputRef("name")] });
      return [p, m] as any as Declared;
    };
    await runtime.deploy("initial", declare("1"));
    if (drift === "a gone resource") world.live.delete("p");
    else if (drift !== "none") world.live.get("p")!.from = "changed";

    const { nodes, calls } = await planAndDeploy(
      { Item, ...world },
      runtime,
      () => declare("2"),
    );

    expect({ p: nodes.p!.decision, m: nodes.m!.decision }).toEqual(expected);
    if (drift === "a param that forces a replace") {
      expect(nodes.p).toMatchObject({
        replaceFields: [{ name: "from", known: true }],
        diff: { updated: { from: "constant", label: "2" } },
      });
    }
    expect(calls).toEqual(deployed);
    runtime.close();
  },
);

// `p` is the placeholder, and its links take the revision of `m`. Deploy
// repairs the drift of `p` only if the revision turns out to stay the same.
it.each([{ moves: true }, { moves: false }])(
  "shows the drift of a cycle's placeholder and what a change of another member does to it, when that moves the revision: $moves",
  async ({ moves }) => {
    const { Item, ...world } = createWorld({ moves });
    const runtime = createRuntime({
      registry: world.registry,
      driftDetection: true,
    });
    const declare = (label: string) => {
      const p: any = new Item("p", {
        config: { name: "p", label: "1", from: "constant" } as any,
      });
      const m: any = new Item("m", {
        config: { name: "m", label, from: p.outputRef("arn") } as any,
      });
      p.contribute({ links: [m.outputRef("revision")] });
      return [p, m] as any as Declared;
    };
    await runtime.deploy("initial", declare("1"));
    world.live.get("p")!.label = "changed";

    const { nodes, calls } = await planAndDeploy(
      { Item, ...world },
      runtime,
      () => declare("2"),
    );

    expect(nodes.p).toMatchObject({
      decision: "drift-update",
      diff: { updated: { label: "1", links: expect.anything() } },
    });
    expect(nodes.m).toMatchObject({ decision: "update" });
    expect(calls).toEqual(["update m", "update p"]);
    runtime.close();
  },
);

it("shows what deploy does with the resources that use a resource that is gone", async () => {
  const { world, runtime } = await start({});
  // `d` takes the label of `b`, and `e` the name, which the new `b` keeps.
  const declare = () => {
    const [a, b, c] = world.declare("1");
    const reads = (id: string, output: string) =>
      new world.Item(id, {
        config: { name: id, label: "1", from: b.outputRef(output) } as any,
      });
    return [a, b, c, reads("d", "revision"), reads("e", "name")] as any;
  };
  await runtime.deploy("readers", declare());
  world.live.delete("b");

  const { nodes, calls } = await planAndDeploy(world, runtime, declare);

  expect(nodes.b).toMatchObject({ decision: "drift-recreate" });
  expect(nodes.c).toMatchObject({
    decision: "replace",
    replaceFields: [{ name: "from", known: false }],
  });
  // The provider could give the new `b` another revision.
  expect(nodes.d).toMatchObject({ decision: "replace" });
  expect(nodes.e).toMatchObject({ decision: "noop" });
  expect(calls).toEqual(["create b", "delete c", "create c"]);
  runtime.close();
});

// A process that made the credential still has its value. Deploy then gives
// it to the new resource, and `b` does not change. Plan does not use values
// in memory, so it plans a rotation in both cases.
it.each([
  { held: true, deployed: ["delete b", "create b", "create d"] },
  { held: false, deployed: ["rotate token", "update b", "create d"] },
])(
  "shows the replace as possible when the unknown value is a credential, with its value in memory: $held",
  async ({ held, deployed }) => {
    const world = createWorld();
    const runtime = createRuntime({
      registry: world.registry,
      driftDetection: true,
    });
    const declare = (names: string[]) => {
      const token: any = new world.Token("token", { config: {} });
      return [
        token,
        ...names.map(
          (name) =>
            new world.Item(name, {
              config: {
                name,
                label: "1",
                from: "constant",
                secret: token.credentials.Value,
              } as any,
            }),
        ),
      ] as Declared;
    };
    await runtime.deploy("initial", declare(["b"]));
    world.live.get("b")!.from = "changed";
    if (!held) clearHeldCredentials();
    const { nodes, calls } = await planAndDeploy(world, runtime, () =>
      declare(["b", "d"]),
    );

    expect(nodes.token).toMatchObject({ rotates: ["Value"] });
    expect(nodes.b).toMatchObject({
      decision: "drift-replace",
      replaceFields: [{ name: "from", known: false }],
    });
    expect([...calls].sort()).toEqual([...deployed].sort());
    runtime.close();
  },
);

it("leaves a possible replace that rejectReplace refuses to deploy", async () => {
  for (const moves of [true, false]) {
    const world = createWorld({ moves, refuses: true });
    const runtime = createRuntime({
      registry: world.registry,
      driftDetection: true,
    } as any);
    await runtime.deploy("first", world.declare("1"));
    world.live.get("b")!.from = "elsewhere";
    world.calls.length = 0;

    const { nodes } = await createPlan({
      resources: world.declare("2"),
      state: runtime.state,
      app: "shop",
      stage: "prod",
      registry: world.registry,
      driftDetection: true,
    });
    expect(nodes.find(({ id }) => id === "b")).toMatchObject({
      decision: "drift-replace",
      replaceFields: [{ name: "from", known: false }],
    });

    const deployed = runtime.deploy("second", world.declare("2"));
    if (moves) await deployed;
    else {
      await expect(deployed).rejects.toThrow(
        "from was changed outside deploy. Change it back there, or pass --replace b to replace the resource. Keep it.",
      );
    }
    expect(world.calls).toEqual(
      moves ? ["update a", "update b"] : ["update a"],
    );
  }
});
