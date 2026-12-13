/**
 * Named, minimized histories that deploy must keep handling as it does now.
 * Each one gives the code before, the failure if any, the code after, and
 * what plan, deploy and the cloud show at each step, then repeats the
 * deploy, which must change nothing, and destroys, which must leave nothing.
 * Other histories of the same list have tests elsewhere. See "Regression
 * Histories" in docs/internals/durable-execution.md for the whole list.
 */
import { describe, expect, it } from "vitest";
import { createPlan } from "../../src/planner";
import {
  defineWorld,
  k,
  n,
  type CodeResource,
  type TypeInfo,
} from "../helpers/fake-cloud";
import { createRuntime } from "../helpers/in-memory-runtime";

// Routes block the deletes of the integrations they use, as in API Gateway.
// The second group is the loop of retired instances from "deletes that
// deploy cannot order" in apply-graph.test.ts.
const types: Record<string, TypeInfo> = {
  Fn: { blocks: [], createFirst: true },
  Api: { blocks: [], createFirst: true },
  Integration: { blocks: ["Api"] },
  Route: { blocks: ["Api", "Integration"] },
  Y: { blocks: [] },
  D: { blocks: ["Y", "E"], createFirst: true },
  E: { blocks: ["D"] },
  Z: { blocks: [] },
};

/** Two routes on two integrations; `swapped` gives each the other's. */
const routes = (swapped: boolean): CodeResource[] => [
  { id: "fn", type: "Fn", deps: [] },
  { id: "api", type: "Api", deps: [] },
  { id: "int1", type: "Integration", deps: [k("api"), n("fn")] },
  { id: "int2", type: "Integration", deps: [k("api"), n("fn")] },
  { id: "r1", type: "Route", deps: [k("api"), n(swapped ? "int2" : "int1")] },
  { id: "r2", type: "Route", deps: [k("api"), n(swapped ? "int1" : "int2")] },
];
const replaced = { int1: "/new/", int2: "/new/" };

/** `d` uses `e` and `y`. */
const loopV0: CodeResource[] = [
  { id: "y", type: "Y", deps: [] },
  { id: "e", type: "E", deps: [] },
  { id: "d", type: "D", deps: [k("e"), k("y")] },
];
/** `d` is replaced create-first, and `e` moves to use the replacement. */
const loopV1: CodeResource[] = [
  { id: "y", type: "Y", deps: [] },
  { id: "d", type: "D", deps: [] },
  { id: "e", type: "E", deps: [n("d")] },
  { id: "z", type: "Z", deps: [] },
];
/** `e` and `z` are gone, and `y` is replaced. */
const loopV2: CodeResource[] = [
  { id: "y", type: "Y", deps: [] },
  { id: "d", type: "D", deps: [] },
];

const refusal =
  "Deploy cannot order the changes to d and e for a delete-first replace of y";

function setup() {
  const world = defineWorld(types);
  const runtime = createRuntime({ registry: world.registry });
  const plan = (code: CodeResource[], paths: Record<string, string>) =>
    createPlan({
      resources: world.declare(code, paths),
      state: runtime.state,
      app: "shop",
      stage: "prod",
      registry: world.registry,
    });
  const deploy = (
    id: string,
    code: CodeResource[],
    paths: Record<string, string> = {},
  ) =>
    runtime.deploy(id, world.declare(code, paths)).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
  /** Repeats the deploy, which must change nothing, and then destroys. */
  async function settled(code: CodeResource[], paths: Record<string, string>) {
    world.calls.length = 0;
    expect(await deploy("repeat", code, paths)).toBeUndefined();
    expect(world.calls).toEqual([]);
    await runtime.destroy("destroy", world.declare(code, paths));
    expect([...world.live.values()].map(({ rid }) => rid)).toEqual([]);
  }
  /** Deploys the loop up to its failed deploy, which leaves `d` retired. */
  async function failLoop(routesSwapped: boolean) {
    await deploy("v0", [...routes(false), ...loopV0]);
    world.failing.add("create z");
    const failed = await deploy("v1", [...routes(routesSwapped), ...loopV1]);
    expect(failed?.message).toBe("create z failed");
    await runtime.abandon("v1");
    expect(world.mismatches([...routes(false), ...loopV2], {})).toContain(
      "d has 2 instances",
    );
  }
  return { world, runtime, plan, deploy, settled, failLoop };
}

describe("regression histories", () => {
  // Each route moves to the integration that the other used, and both
  // integrations are replaced delete-first. Each delete waits for a route
  // that moves to the other integration, so deploy deletes one route first.
  it("swapped routes", async () => {
    const { world, runtime, plan, deploy, settled } = setup();
    await deploy("v0", routes(false));
    world.calls.length = 0;

    const { nodes } = await plan(routes(true), replaced);
    expect(
      Object.fromEntries(nodes.map(({ id, decision }) => [id, decision])),
    ).toEqual({
      fn: "noop",
      api: "noop",
      int1: "replace",
      int2: "replace",
      r1: "replace",
      r2: "update",
    });
    expect(await deploy("v2", routes(true), replaced)).toBeUndefined();
    expect(world.calls.filter((call) => call.startsWith("delete "))).toEqual([
      "delete r1",
      "delete int1",
      "delete int2",
    ]);
    expect(world.mismatches(routes(true), replaced)).toEqual([]);
    await settled(routes(true), replaced);
    runtime.close();
  });

  // The routes have an order, and the loop of retired instances has none.
  // Plan refuses the whole plan. Deploy fails only the replace of `y`, and
  // changes the routes.
  it("a loop with an order beside a loop without one", async () => {
    const { world, runtime, plan, deploy, failLoop } = setup();
    await failLoop(false);
    world.calls.length = 0;
    const next = [...routes(true), ...loopV2];
    const paths = { ...replaced, y: "/new/" };

    await expect(plan(next, paths)).rejects.toThrow(refusal);
    const error = await deploy("v2", next, paths);
    expect(error?.message).toContain(refusal);
    expect(world.mismatches(next, paths).sort()).toEqual([
      "d has 2 instances",
      "d uses e,y, not ",
      "e is left over",
      "y has an old path",
    ]);
    runtime.close();
  });

  // The way out that the refusal names: deploy the previous version, which
  // deletes the retired instance, then this version.
  it("a loop of retired instances after a failed deploy, and its recovery", async () => {
    const { world, runtime, deploy, settled, failLoop } = setup();
    await failLoop(false);
    const paths = { y: "/new/" };
    const next = [...routes(false), ...loopV2];
    expect((await deploy("v2", next, paths))?.message).toContain(refusal);
    await runtime.abandon("v2");

    expect(await deploy("back", [...routes(false), ...loopV1])).toBeUndefined();
    expect(world.mismatches([...routes(false), ...loopV1], {})).toEqual([]);
    world.calls.length = 0;
    expect(await deploy("forward", next, paths)).toBeUndefined();
    expect(world.calls).toContain("delete y");
    expect(world.mismatches(next, paths)).toEqual([]);
    await settled(next, paths);
    runtime.close();
  });
});
