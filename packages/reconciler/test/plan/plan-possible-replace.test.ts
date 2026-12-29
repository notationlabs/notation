/**
 * Plans in which an update can change an output that another resource takes
 * in a param that forces a replace. Plan cannot know whether the provider
 * changes the output, so it must show the replace as possible.
 *
 * In each scenario, `a` gets an update, because the next code moves its link
 * from `base1` to `base2`. `c` takes an output of `a`, and `g` one of `c`.
 */
import * as v from "valibot";
import { resource } from "../helpers/resources";
import { describe, expect, it } from "vitest";
import type { Plan } from "../../src/plan";
import { resourceStateStore } from "../../src/durable/stores";
import { createPlan } from "../../src/planner";
import { createResourceRegistry } from "../../src/resource-registry";
import {
  defineWorld,
  n,
  type CodeResource,
  type Dep,
  type TypeInfo,
} from "../helpers/fake-cloud";
import { createRuntime } from "../helpers/in-memory-runtime";

const key = (id: string, output: Dep["output"]): Dep => ({
  id,
  key: true,
  output,
});

const types = (revision: "moves" | "stays"): Record<string, TypeInfo> => ({
  Base: { blocks: [] },
  A: { blocks: [], revision },
  C: { blocks: [], revision },
});

const code = (base: string, output: Dep["output"]): CodeResource[] => [
  { id: "base1", type: "Base", deps: [] },
  { id: "base2", type: "Base", deps: [] },
  { id: "a", type: "A", deps: [n(base)] },
  { id: "c", type: "C", deps: [key("a", output)] },
  { id: "g", type: "C", deps: [key("c", "serial")] },
];

/** Deploys `old`, plans `next`, and deploys it. */
async function planAndDeploy(
  types: Record<string, TypeInfo>,
  old: CodeResource[],
  next: CodeResource[],
) {
  const world = defineWorld(types);
  const runtime = createRuntime({ registry: world.registry });
  try {
    await runtime.deploy("old", world.declare(old, {}));
    const plan = await createPlan({
      resources: world.declare(next, {}),
      state: runtime.state,
      app: "shop",
      stage: "prod",
      registry: world.registry,
    });
    world.calls.length = 0;
    const error = await runtime.deploy("next", world.declare(next, {})).then(
      () => undefined,
      (error: Error) => error,
    );
    return { plan, calls: [...world.calls], error };
  } finally {
    runtime.close();
  }
}

/** The decision for each resource, with `?` for a replace that may not be made. */
const decisions = (plan: Plan) =>
  Object.fromEntries(
    plan.nodes.map(({ id, decision, replaceFields, replacedDependency }) => [
      id,
      decision === "replace" &&
      !replacedDependency &&
      !replaceFields?.some(({ known }) => known)
        ? "replace?"
        : decision,
    ]),
  );

describe("a resource that takes an output of a resource that gets an update", () => {
  it("is planned as a possible replace, with the resource that takes its outputs, whether or not the update changes the output", async () => {
    const run = (revision: "moves" | "stays") =>
      planAndDeploy(
        types(revision),
        code("base1", "revision"),
        code("base2", "revision"),
      );
    const moves = await run("moves");
    const stays = await run("stays");

    expect(decisions(moves.plan)).toEqual({
      base1: "noop",
      base2: "noop",
      a: "update",
      c: "replace?",
      g: "replace?",
    });
    expect(moves.plan.nodes.find(({ id }) => id === "c")).toMatchObject({
      replaceFields: [{ name: "outputKeys", known: false }],
    });
    expect(moves.plan.nodes).toEqual(stays.plan.nodes);
    expect(moves.calls.filter((call) => call.startsWith("delete"))).toEqual([
      "delete c",
      "delete g",
    ]);
    expect(stays.calls).toEqual(["update a"]);
  });

  it("is planned as a noop when the schema calls the output immutable", async () => {
    const { plan, calls } = await planAndDeploy(
      types("moves"),
      code("base1", "serial"),
      code("base2", "serial"),
    );

    expect(decisions(plan)).toEqual({
      base1: "noop",
      base2: "noop",
      a: "update",
      c: "noop",
      g: "noop",
    });
    expect(calls).toEqual(["update a"]);
  });

  it("is planned as a possible replace after an update whose outcome was not recorded", async () => {
    const world = defineWorld(types("moves"));
    const runtime = createRuntime({
      registry: world.registry,
      crashAfterStep: /notation:deploy:a:update:remote:attempt:0$/,
    });
    const next = () => world.declare(code("base2", "revision"), {});
    await runtime.deploy("old", world.declare(code("base1", "revision"), {}));
    await expect(runtime.deploy("next", next())).rejects.toThrow(
      "simulated process crash",
    );
    await runtime.abandon("next");
    // The code goes back to what the record of `a` has.
    const plan = await createPlan({
      resources: world.declare(code("base1", "revision"), {}),
      state: runtime.state,
      app: "shop",
      stage: "prod",
      registry: world.registry,
    });
    runtime.close();

    expect(decisions(plan)).toMatchObject({ a: "update", c: "replace?" });
  });

  it("is planned with the resource that deploy deletes first if it makes the replace", async () => {
    const blocked: Record<string, TypeInfo> = {
      ...types("stays"),
      P: { blocks: ["C"] },
    };
    const withUser = (base: string): CodeResource[] => [
      ...code(base, "revision").filter(({ id }) => id !== "g"),
      { id: "p", type: "P", deps: [n("c")] },
    ];
    const { plan, calls, error } = await planAndDeploy(
      blocked,
      withUser("base1"),
      withUser("base2"),
    );

    expect(decisions(plan)).toMatchObject({ c: "replace?", p: "replace" });
    expect(plan.nodes.find(({ id }) => id === "p")).toMatchObject({
      replacedDependency: "c",
    });
    expect(error).toBeUndefined();
    expect(calls).toEqual(["update a"]);
  });

  it("does not make plan refuse a replace that deploy cannot order, unless the replace is certain", async () => {
    // d's retired instance uses e, and e uses d, so neither can be deleted
    // first. Both block the delete of y, which takes a's revision.
    const world = defineWorld({
      Base: { blocks: [] },
      A: { blocks: [], revision: "stays" },
      Y: { blocks: [] },
      D: { blocks: ["Y", "E"], createFirst: true },
      E: { blocks: ["D"] },
    });
    const next = (base: string): CodeResource[] => [
      { id: "base1", type: "Base", deps: [] },
      { id: "base2", type: "Base", deps: [] },
      { id: "a", type: "A", deps: [n(base)] },
      { id: "y", type: "Y", deps: [key("a", "revision")] },
      { id: "d", type: "D", deps: [] },
    ];
    const runtime = createRuntime({ registry: world.registry });
    await runtime.deploy(
      "old",
      world.declare(
        [...next("base1"), { id: "e", type: "E", deps: [n("d")] }],
        {},
      ),
    );
    await runtime.stores.updateStore({
      definition: resourceStateStore,
      id: runtime.state.storeId("d"),
      updater: (draft: any) => {
        draft.retired = [
          {
            config: {},
            params: draft.params,
            output: draft.output,
            dependsOn: ["e", "y"],
            retiredAt: "2026-01-01T00:00:00.000Z",
          },
        ];
      },
    });
    const plan = (base: string, paths: Record<string, string>) =>
      createPlan({
        resources: world.declare(next(base), paths),
        state: runtime.state,
        app: "shop",
        stage: "prod",
        registry: world.registry,
      });

    expect(decisions(await plan("base2", {}))).toMatchObject({
      a: "update",
      y: "replace?",
    });
    await expect(plan("base1", { y: "/new/" })).rejects.toThrow(
      "Deploy cannot order the changes to d and e",
    );
    // The new instance of `a` has another revision, so y is replaced too.
    await expect(plan("base1", { a: "/new/" })).rejects.toThrow(
      "Deploy cannot order the changes to d and e",
    );
    runtime.close();
  });
});

describe("a resource that takes a param of a resource that gets an update", () => {
  /** With `readable`, the read returns `label` and `region` in capitals. */
  function declareWorld(readable: boolean) {
    const live = new Map<string, Record<string, string>>();
    const calls: string[] = [];
    const Item = resource({
      type: "test/normalized/item",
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
        label: {
          propertyType: "param",
          presence: "optional",
          value: v.string(),
        },
        region: {
          propertyType: "param",
          presence: "optional",
          immutable: true,
          value: v.string(),
        },
        from: {
          propertyType: "param",
          presence: "optional",
          immutable: true,
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          calls.push(`create ${params.name}`);
          live.set(params.name, { ...params });
        },
        ...(readable
          ? {
              read: async ({ name }: any) => {
                const { label, region, ...rest } = live.get(name)!;
                return {
                  ...rest,
                  ...(label ? { label: label.toUpperCase() } : {}),
                  ...(region ? { region: region.toUpperCase() } : {}),
                } as any;
              },
            }
          : {}),
        update: async ({ name }: any, _patch: any, { label }: any) => {
          calls.push(`update ${name}`);
          live.get(name)!.label = label;
        },
        delete: async ({ name }: any) => {
          calls.push(`delete ${name}`);
          live.delete(name);
        },
      } as any);
    /** `from` is the param of `a` that `b` takes, or a value. */
    const declare = (label: string, from: { param: string } | string) => {
      const a: any = new Item("a", {
        config: { name: "a", label, region: "eu" } as any,
      });
      const b = new Item("b", {
        config: {
          name: "b",
          from: typeof from === "string" ? from : a.outputRef(from.param),
        } as any,
      });
      return [a, b];
    };
    return { calls, declare, registry: createResourceRegistry([Item]) };
  }

  async function run(options: {
    readable: boolean;
    first: { param: string } | string;
    next: { param: string };
  }) {
    const { calls, declare, registry } = declareWorld(options.readable);
    const runtime = createRuntime({ registry });
    await runtime.deploy("first", declare("old", options.first));
    calls.length = 0;
    const plan = await createPlan({
      resources: declare("blue", options.next),
      state: runtime.state,
      app: "shop",
      stage: "prod",
      registry,
      driftDetection: false,
    });
    await runtime.deploy("second", declare("blue", options.next));
    runtime.close();
    return { b: plan.nodes.find(({ id }) => id === "b"), calls };
  }

  it.each([
    { first: "blue", deployed: ["update a", "delete b", "create b"] },
    { first: "BLUE", deployed: ["update a"] },
  ])(
    "is planned as a possible replace, as the provider can return another value than the one sent, from $first",
    async ({ first, deployed }) => {
      const { b, calls } = await run({
        readable: true,
        first,
        next: { param: "label" },
      });

      expect(b).toMatchObject({
        decision: "replace",
        replaceFields: [{ name: "from", known: false }],
      });
      expect(calls).toEqual(deployed);
    },
  );

  it("is planned with the value sent when the resource has no read", async () => {
    const { b, calls } = await run({
      readable: false,
      first: "blue",
      next: { param: "label" },
    });

    expect(b).toMatchObject({ decision: "noop" });
    expect(calls).toEqual(["update a"]);
  });

  it("is planned with the value in state of a param that only a replace changes", async () => {
    const region = { param: "region" };
    const { b, calls } = await run({
      readable: true,
      first: region,
      next: region,
    });

    expect(b).toMatchObject({ decision: "noop", params: { from: "EU" } });
    expect(calls).toEqual(["update a"]);
  });
});

describe("a protected resource that takes an output of a resource that gets an update", () => {
  function declareWorld(moves: boolean) {
    const live = new Map<string, { label: string; version: number }>();
    const calls: string[] = [];
    const Item = resource({
      type: "test/possible/item",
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
        label: {
          propertyType: "param",
          presence: "required",
          value: v.string(),
        },
        from: {
          propertyType: "param",
          presence: "optional",
          immutable: true,
          value: v.string(),
        },
        version: {
          propertyType: "computed",
          presence: "required",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async ({ name, label }: any) => {
          calls.push(`create ${name}`);
          live.set(name, { label, version: 1 });
        },
        read: async ({ name }: any) => {
          const { label, version } = live.get(name)!;
          return { name, label, version: `v${version}` } as any;
        },
        update: async ({ name }: any, _patch: any, { label }: any) => {
          calls.push(`update ${name}`);
          const item = live.get(name)!;
          item.label = label;
          if (moves) item.version += 1;
        },
        delete: async ({ name }: any) => {
          calls.push(`delete ${name}`);
          live.delete(name);
        },
        rejectChange: (_previous: any, _desired: any, { replace }: any) =>
          replace ? "it holds data" : undefined,
      } as any);
    const declare = (label: string) => {
      const a = new Item("a", { config: { name: "a", label } as any });
      const child = new Item("child", {
        config: {
          name: "child",
          label: "1",
          from: (a as any).outputRef("version"),
        } as any,
      });
      const reader = new Item("reader", {
        config: {
          name: "reader",
          label: (a as any).outputRef("label"),
        } as any,
      });
      return [a, child, reader];
    };
    return { calls, declare, registry: createResourceRegistry([Item]) };
  }

  it.each([{ moves: false }, { moves: true }])(
    "is planned as a possible replace, and deploy refuses it only if the output changes, moves: $moves",
    async ({ moves }) => {
      const { calls, declare, registry } = declareWorld(moves);
      const runtime = createRuntime({ registry });
      await runtime.deploy("first", declare("1"));
      calls.length = 0;
      const plan = await createPlan({
        resources: declare("2"),
        state: runtime.state,
        app: "shop",
        stage: "prod",
        registry,
      });

      expect(decisions(plan)).toEqual({
        a: "update",
        child: "replace?",
        reader: "update",
      });
      // The provider can return another label than the one that deploy sends.
      expect(
        plan.nodes.find(({ id }) => id === "reader")!.params!.label,
      ).toEqual({ $unknown: "after-apply" });
      const deploy = runtime.deploy("second", declare("2"));
      if (moves) await expect(deploy).rejects.toThrow("it holds data");
      else await deploy;
      expect(calls).not.toContain("delete child");
      runtime.close();
    },
  );
});
