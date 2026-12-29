/**
 * Tests of the apply graph. The scenarios come from the models that the
 * graph was designed with: the shapes of the API Gateway and R2 types that
 * ship today, and generic shapes that no shipped type forms yet. Each runs
 * through a durable deploy against the cloud of `fake-cloud.ts`.
 */
import {
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { MemoryStateBackend, type StateNode } from "@notation/state";
import { describe, expect, it, vi } from "vitest";
import {
  applyNodeId,
  buildApplyGraph,
  FALLBACK_SEARCH_LIMIT,
  type CredentialConsumers,
} from "../../src/apply-graph";
import { ResourceCycleError, orderDeployUnits } from "../../src/cycles";
import { createPlan } from "../../src/planner";
import type { ResourceRegistry } from "../../src/resource-registry";
import {
  defineWorld,
  deployScenario,
  k,
  n,
  type CodeResource,
  type Op,
  type Scenario,
  type TypeInfo,
} from "../helpers/fake-cloud";
import { resourceStateStore } from "../../src/durable/stores";
import { createRuntime } from "../helpers/in-memory-runtime";

// The types that ship today, with the types whose delete each one blocks,
// and whether each one is replaced create-first.
const real: Record<string, TypeInfo> = {
  Fn: { blocks: [], createFirst: true },
  Api: { blocks: [], createFirst: true },
  Integration: { blocks: ["Api"] },
  Authorizer: { blocks: ["Api"] },
  Route: { blocks: ["Api", "Integration", "Authorizer"] },
  Stage: { blocks: ["Api"] },
  Bucket: { blocks: [] },
  Domain: { blocks: ["Bucket"] },
  Lifecycle: { blocks: ["Bucket"] },
  Public: { blocks: ["Bucket"] },
};
const apiCode: CodeResource[] = [
  { id: "fn", type: "Fn", deps: [] },
  { id: "api", type: "Api", deps: [] },
  { id: "int1", type: "Integration", deps: [k("api"), n("fn")] },
  { id: "int2", type: "Integration", deps: [k("api"), n("fn")] },
  { id: "auth", type: "Authorizer", deps: [k("api")] },
  { id: "r1", type: "Route", deps: [k("api"), n("int1"), n("auth")] },
  { id: "r2", type: "Route", deps: [k("api"), n("int2"), n("auth")] },
  { id: "stage", type: "Stage", deps: [k("api")] },
];
const repointed = apiCode.map((resource) =>
  resource.id === "r1"
    ? { ...resource, deps: [k("api"), n("int2"), n("auth")] }
    : resource,
);
const bucketCode: CodeResource[] = [
  { id: "bucket", type: "Bucket", deps: [] },
  { id: "domain", type: "Domain", deps: [k("bucket")] },
  { id: "rule", type: "Lifecycle", deps: [k("bucket")] },
  { id: "public", type: "Public", deps: [k("bucket")] },
];
const same = (
  code: CodeResource[],
  forced: string[],
  types = real,
): Scenario => ({ types, old: code, next: code, forced });

const scenarios: Record<string, Scenario> = {
  "the API, replaced create-first, with integrations, an authorizer and routes that use it":
    same(apiCode, ["api"]),
  "an integration, replaced delete-first, which a route blocks": same(apiCode, [
    "int1",
  ]),
  "an integration and the authorizer, replaced at once, which one route both uses":
    same(apiCode, ["int1", "auth"]),
  "two integrations and the authorizer, replaced at once, with routes that share them":
    same(apiCode, ["int1", "int2", "auth"]),
  "an integration replaced while a route moves away from it in code": {
    types: real,
    old: apiCode,
    next: repointed,
    forced: ["int1"],
  },
  "an integration removed from code while the route that used it moves away": {
    types: real,
    old: apiCode,
    next: repointed.filter(({ id }) => id !== "int1"),
    forced: [],
  },
  "an integration removed from code and the authorizer replaced": {
    types: real,
    old: apiCode,
    next: repointed.filter(({ id }) => id !== "int1"),
    forced: ["auth"],
  },
  "a bucket, replaced delete-first, with three resources that block it": same(
    bucketCode,
    ["bucket"],
  ),
  "a bucket replaced while a resource that blocks it is removed from code": {
    types: real,
    old: bucketCode,
    next: bucketCode.filter(({ id }) => id !== "public"),
    forced: ["bucket"],
  },
  "an edge reversed in code, with the blocking type replaced create-first": {
    types: {
      Y: { blocks: [] },
      D: { blocks: ["Y"], createFirst: true },
    },
    old: [
      { id: "y", type: "Y", deps: [] },
      { id: "d", type: "D", deps: [n("y")] },
    ],
    next: [
      { id: "d", type: "D", deps: [] },
      { id: "y", type: "Y", deps: [n("d")] },
    ],
    forced: ["d", "y"],
  },
  "an edge reversed in code, with both types replaced delete-first": {
    types: { Y: { blocks: [] }, D: { blocks: ["Y"] } },
    old: [
      { id: "y", type: "Y", deps: [] },
      { id: "d", type: "D", deps: [n("y")] },
    ],
    next: [
      { id: "d", type: "D", deps: [] },
      { id: "y", type: "Y", deps: [n("d")] },
    ],
    forced: ["d", "y"],
  },
  "the API replaced delete-first, with a route that blocks it and an integration":
    same(apiCode, ["api"], { ...real, Api: { blocks: [] } }),
  "a cycle, with its placeholder replaced": same(
    [
      { id: "p", type: "P", deps: [n("m")] },
      { id: "m", type: "M", deps: [n("p")] },
    ],
    ["p"],
    { P: { blocks: [] }, M: { blocks: ["P"] } },
  ),
  "a cycle, with the member that blocks the placeholder replaced": same(
    [
      { id: "p", type: "P", deps: [n("m")] },
      { id: "m", type: "M", deps: [n("p")] },
    ],
    ["m"],
    { P: { blocks: [] }, M: { blocks: ["P"] } },
  ),
  "a cycle of create-first types, with both replaced": same(
    [
      { id: "p", type: "P", deps: [n("m")] },
      { id: "m", type: "M", deps: [n("p")] },
    ],
    ["p", "m"],
    {
      P: { blocks: [], createFirst: true },
      M: { blocks: [], createFirst: true },
    },
  ),
  "three resources whose edges reverse in code, all replaced, where deleting a dependent first would make a loop":
    {
      types: { A: { blocks: ["A"] } },
      old: [
        { id: "y1", type: "A", deps: [] },
        { id: "y2", type: "A", deps: [n("y1")] },
        { id: "r", type: "A", deps: [n("y2")] },
      ],
      next: [
        { id: "r", type: "A", deps: [] },
        { id: "y1", type: "A", deps: [n("r")] },
        { id: "y2", type: "A", deps: [] },
      ],
      forced: ["r", "y1", "y2"],
    },
  "a dependent moved away from a replaced resource, where applying it first would make a loop":
    {
      types: { Y: { blocks: [] }, D: { blocks: ["Y"] }, E: { blocks: ["D"] } },
      old: [
        { id: "y", type: "Y", deps: [] },
        { id: "d", type: "D", deps: [n("y")] },
        { id: "e", type: "E", deps: [n("d")] },
      ],
      next: [
        { id: "y", type: "Y", deps: [] },
        { id: "d", type: "D", deps: [] },
        { id: "e", type: "E", deps: [n("y")] },
      ],
      forced: ["y", "d"],
    },
  "a chain of three, each blocking the one before, with the first two replaced":
    same(
      [
        { id: "a", type: "A", deps: [] },
        { id: "b", type: "B", deps: [n("a")] },
        { id: "c", type: "C", deps: [n("b")] },
      ],
      ["a", "b"],
      { A: { blocks: [] }, B: { blocks: ["A"] }, C: { blocks: ["B"] } },
    ),
  // From the random graphs (seed 8005, index 16006), reduced. `x5` blocks
  // x2's delete only through `x3`, which code removes, and `x2` blocks x0's
  // delete only through `x1`. When only a record that uses the replaced
  // resource directly could be applied before its delete, `x5` was deleted
  // first, which closed a loop with no pair to switch, and deploy refused
  // x2's replace. An order exists: update `x1`, then delete `x0`.
  "records that block deletes through a removed resource, whose edges reverse in code":
    {
      types: { T1: { blocks: ["T1"] } },
      old: [
        { id: "x0", type: "T1", deps: [] },
        { id: "x1", type: "T1", deps: [n("x0")] },
        { id: "x2", type: "T1", deps: [n("x1")] },
        { id: "x3", type: "T1", deps: [n("x2")] },
        { id: "x5", type: "T1", deps: [n("x3")] },
      ],
      next: [
        { id: "x2", type: "T1", deps: [] },
        { id: "x5", type: "T1", deps: [] },
        { id: "x0", type: "T1", deps: [n("x5")] },
        { id: "x1", type: "T1", deps: [] },
      ],
      forced: ["x0", "x2"],
    },
  // From the random graphs (seed 1019, index 2525), reduced. When the
  // fallback switched the first pair on a loop in sorted order and kept it,
  // it switched `[x3, x1]`, which left a loop with no pair, and deploy
  // refused x1's replace. Switching only `[x5, x3]` leaves no loop.
  "a chain of four whose edges reverse in code, two of them replaced": {
    types: {
      T1: { blocks: ["T2", "T3"] },
      T2: { blocks: [] },
      T3: { blocks: ["T1"] },
    },
    old: [
      { id: "x1", type: "T2", deps: [] },
      { id: "x3", type: "T1", deps: [n("x1")] },
      { id: "x5", type: "T3", deps: [n("x3")] },
      { id: "x6", type: "T1", deps: [n("x5")] },
    ],
    next: [
      { id: "x3", type: "T1", deps: [] },
      { id: "x6", type: "T1", deps: [] },
      { id: "x1", type: "T2", deps: [n("x6")] },
      { id: "x5", type: "T3", deps: [n("x1")] },
    ],
    forced: ["x1", "x3"],
  },
  // From the random graphs with credentials (seed 7000). `x1` is the
  // placeholder of the cycle of `x1` and `x4`, and its edge to `x0` is
  // stale. `x0` waits for `x4`, which waits for x1's apply node. When that
  // node made `x1` count as applied, the delete of `x0` did not wait for x1's
  // full node, which is what moves `x1` away. x4's chain puts x0's turn
  // before that node, so the cloud refused the delete in every deploy.
  "a placeholder with a stale edge to a resource that takes a credential of a member of its cycle":
    {
      types: {
        T0: { blocks: [], producer: true },
        T1: { blocks: ["T3"] },
        T2: { blocks: ["T3"] },
        T3: { blocks: [] },
      },
      old: [
        { id: "x0", type: "T3", deps: [] },
        { id: "x1", type: "T2", deps: [n("x0")] },
        { id: "x2", type: "T1", deps: [n("x0")] },
        { id: "x3", type: "T1", deps: [] },
        { id: "x4", type: "T0", deps: [] },
      ],
      next: [
        { id: "x1", type: "T2", deps: [{ ...n("x4"), credential: true }] },
        { id: "x4", type: "T0", deps: [n("x1")] },
        { id: "x3", type: "T1", deps: [n("x1")] },
        { id: "x0", type: "T3", deps: [{ ...n("x4"), credential: true }] },
        { id: "x2", type: "T1", deps: [n("x3")] },
      ],
      forced: ["x0"],
    },
};

// A placeholder `p` replaced create-first, whose old instance uses `y`,
// which is replaced delete-first after `m`, a member of `p`'s cycle.
const placeholderRetired: Scenario = {
  types: {
    Y: { blocks: [] },
    P: { blocks: ["Y"], createFirst: true },
    M: { blocks: [] },
  },
  old: [
    { id: "y", type: "Y", deps: [] },
    { id: "p", type: "P", deps: [k("y"), n("m")] },
    { id: "m", type: "M", deps: [n("p")] },
  ],
  next: [
    { id: "p", type: "P", deps: [n("m")] },
    { id: "m", type: "M", deps: [n("p")] },
    { id: "y", type: "Y", deps: [k("m")] },
  ],
  forced: ["y"],
};

/**
 * `count` copies of a scenario side by side, with the IDs of copy i
 * prefixed with `c<i>`.
 */
function copies(scenario: Scenario, count: number): Scenario {
  const copy = (code: CodeResource[], index: number) =>
    code.map((resource) => ({
      ...resource,
      id: `c${index}${resource.id}`,
      deps: resource.deps.map((dep) => ({ ...dep, id: `c${index}${dep.id}` })),
    }));
  const all = (code: CodeResource[]) =>
    Array.from({ length: count }, (_, index) => copy(code, index)).flat();
  return {
    types: scenario.types,
    old: all(scenario.old),
    next: all(scenario.next),
    forced: Array.from({ length: count }, (_, index) =>
      scenario.forced.map((id) => `c${index}${id}`),
    ).flat(),
  };
}

// A chain of nine records of a type that blocks the delete of its own type,
// where only the last uses the first in code. Its loops are connected, and
// the search needs about 2,900 graphs to remove them, more than
// `FALLBACK_SEARCH_LIMIT`. The chain of four beside it is a group of its
// own, which needs two graphs.
const overSearchLimit = (() => {
  const chain = Array.from({ length: 9 }, (_, index) => `a${index}`);
  const four =
    scenarios[
      "a chain of four whose edges reverse in code, two of them replaced"
    ]!;
  return {
    types: { ...four.types, A: { blocks: ["A"] } },
    old: [
      ...chain.map((id, index) => ({
        id,
        type: "A",
        deps: index === 0 ? [] : [n(chain[index - 1]!)],
      })),
      ...four.old,
    ],
    next: [
      ...chain.map((id) => ({
        id,
        type: "A",
        deps: id === "a8" ? [n("a0")] : [],
      })),
      ...four.next,
    ],
    forced: ["a0", ...four.forced],
  } satisfies Scenario;
})();

describe("apply graph", () => {
  describe("deploys each scenario of the models in one deploy", () => {
    it.each(Object.entries(scenarios))("%s", async (_name, scenario) => {
      const { world, runtime, paths, error } = await deployScenario(scenario);

      expect(error).toBeUndefined();
      expect(world.mismatches(scenario.next, paths)).toEqual([]);
      runtime.close();
    });
  });

  // Each case injects a failure into an operation of a resource, and then
  // runs a deploy without failures, which must leave the cloud as the code
  // says.
  describe("converges on the next deploy after a failure", () => {
    const cases = Object.entries(scenarios).flatMap(([name, scenario]) =>
      [
        ...new Set([...scenario.old, ...scenario.next].map(({ id }) => id)),
      ].flatMap((rid) =>
        (["create", "update", "delete"] as Op[]).map((op) => ({
          name,
          scenario,
          failure: { op, rid },
        })),
      ),
    );
    it.each(cases)(
      "$name, when $failure.op $failure.rid fails",
      async ({ scenario, failure }) => {
        const { world, runtime, paths, next } = await deployScenario(
          scenario,
          failure,
        );
        await runtime.abandon("next");
        world.failing.clear();
        await runtime.deploy("again", next());

        expect(world.mismatches(scenario.next, paths)).toEqual([]);
        runtime.close();
      },
    );
  });

  // Code makes `y` a member of the cycle of the placeholder `p`, which still
  // uses `y` and `x` in state. p's update comes after y's apply node, so only
  // a replace of `p` can end its use before the deletes of `y` and `x`.
  describe("replaces a resource that joins the cycle of a placeholder that uses it", () => {
    const joins = {
      types: {
        Y: { blocks: [] },
        X: { blocks: ["Y"] },
        P: { blocks: ["Y", "X"] },
        M: { blocks: [] },
      },
      old: [
        { id: "y", type: "Y", deps: [] },
        { id: "x", type: "X", deps: [n("y")] },
        { id: "p", type: "P", deps: [n("y"), n("x")] },
        { id: "m", type: "M", deps: [] },
      ],
      next: [
        { id: "p", type: "P", deps: [n("m")] },
        { id: "y", type: "Y", deps: [n("p")] },
        { id: "x", type: "X", deps: [n("y")] },
        { id: "m", type: "M", deps: [n("y")] },
      ],
      forced: ["y"],
    } satisfies Scenario;
    const message =
      "Deploy cannot replace y, which is in a cycle with p: p still uses y and blocks its delete, and p still uses x and blocks its delete.";
    const plan = (
      {
        world,
        runtime,
        paths,
      }: Pick<
        Awaited<ReturnType<typeof deployScenario>>,
        "world" | "runtime" | "paths"
      >,
      next: CodeResource[],
    ) =>
      createPlan({
        resources: world.declare(next, paths),
        state: runtime.state,
        app: "shop",
        stage: "prod",
        registry: world.registry,
      });

    it("fails the replace before it deletes any record, when the placeholder is kept, and plan refuses it", async () => {
      const deployed = await deployScenario(joins);
      const { world, runtime, error } = deployed;

      expect(error).toMatchObject({
        name: "ResourcesFailedError",
        failed: [
          { resourceId: "y", message: expect.stringContaining(message) },
        ],
      });
      expect(world.calls.filter((call) => /^delete /.test(call))).toEqual([]);
      await expect(plan(deployed, joins.next)).rejects.toThrow(message);

      // The way out that the error names: `p` moves away before `y` joins.
      await runtime.abandon("next");
      const between = joins.next.map((resource) =>
        resource.id === "y" ? { ...resource, deps: [] } : resource,
      );
      await runtime.deploy("between", world.declare(between, {}));
      await runtime.deploy("again", world.declare(joins.next, deployed.paths));
      expect(world.mismatches(joins.next, deployed.paths)).toEqual([]);
      runtime.close();
    });

    it.each([
      { name: "delete-first", createFirst: false },
      {
        name: "create-first, with a retired instance that uses it",
        createFirst: true,
      },
    ])(
      "when the placeholder is replaced too, $name",
      async ({ createFirst }) => {
        const scenario: Scenario = {
          ...joins,
          types: { ...joins.types, P: { blocks: ["Y", "X"], createFirst } },
          forced: ["p", "y"],
        };
        const { world, runtime, paths, error } = await deployScenario(scenario);

        expect(error).toBeUndefined();
        expect(world.calls).toContain("delete y");
        expect(world.mismatches(scenario.next, paths)).toEqual([]);
        runtime.close();
      },
    );

    it("is planned when the placeholder is replaced too", async () => {
      const world = defineWorld(joins.types);
      const runtime = createRuntime({ registry: world.registry });
      await runtime.deploy("old", world.declare(joins.old, {}));
      const paths = { p: "/new/", y: "/new/" };
      const { nodes } = await plan({ world, runtime, paths }, joins.next);

      expect(nodes).toContainEqual(
        expect.objectContaining({ id: "y", decision: "replace" }),
      );
      runtime.close();
    });

    it.each(["create p", "delete p"])(
      "deletes no other record when the replace of the placeholder fails at %s, and converges on the next deploy",
      async (call) => {
        const [op, rid] = call.split(" ") as [Op, string];
        const scenario = { ...joins, forced: ["p", "y"] };
        const { world, runtime, paths, error, next } = await deployScenario(
          scenario,
          { op, rid },
        );

        expect(String(error)).not.toContain("Deploy cannot replace");
        expect(error).toBeDefined();
        expect(
          world.calls.filter((made) => /^delete [xy]$/.test(made)),
        ).toEqual([]);
        await runtime.abandon("next");
        world.failing.clear();
        await runtime.deploy("again", next());
        expect(world.mismatches(scenario.next, paths)).toEqual([]);
        runtime.close();
      },
    );
  });

  it("updates a dependent that code moves away from a resource replaced delete-first, before the delete, and does not delete it", async () => {
    const { world, runtime, error } = await deployScenario({
      types: real,
      old: apiCode,
      next: repointed,
      forced: ["int1"],
    });

    expect(error).toBeUndefined();
    expect(world.calls).not.toContain("delete r1");
    expect(world.calls.indexOf("update r1")).toBeLessThan(
      world.calls.indexOf("delete int1"),
    );
    runtime.close();
  });

  it("deletes only the records that block the delete-first replace, and only what fails depends on stays as it is", async () => {
    const { world, runtime, error } = await deployScenario(
      same(apiCode, ["int1"]),
      { op: "create", rid: "int1" },
    );

    // r1 blocks int1, so it was deleted first. int1's create failed, so r1,
    // which needs it, is left. Every other resource is as it was.
    expect(error).toMatchObject({
      name: "ResourcesFailedError",
      failed: [{ resourceId: "int1", message: "create int1 failed" }],
      blocked: [{ resourceId: "r1", after: ["int1"] }],
    });
    expect(world.calls).toEqual(["delete r1", "delete int1"]);
    expect(await runtime.state.get("r1")).toBeUndefined();
    runtime.close();
  });

  it("deletes the retired instance of a placeholder that blocks a delete-first replace, and runs the placeholder's second phase, without a conflict on its record", async () => {
    // `p` is replaced create-first, and its retired instance still uses
    // `y`. `y` waits only for `m`, so the delete of that instance and the
    // second phase of `p` both follow `p`'s apply node, and both write
    // `p`'s record.
    const { world, runtime, paths, error } =
      await deployScenario(placeholderRetired);

    expect(error).toBeUndefined();
    expect(world.mismatches(placeholderRetired.next, paths)).toEqual([]);
    runtime.close();
  });
});

// From the random scenarios (graphs seed 19). In state, `d` uses `e` and
// `e` uses `y`, and every `T` blocks the delete of a `T`. In code, neither
// uses the other, and `y` and `d` take p's key. `d` reaches `y` in state
// only through `e`. When only a record that uses `y` directly could be
// applied before y's delete, `d` was deleted for y's replace after
// `decide:y`, and `replace-delete:y` waited for `apply:e`, which waited for
// `apply:d`. So p's chain nested d's turn inside y's turn, and the fallback
// deleted `d` first. Now `d` is applied before y's delete, as y's cascade
// reaches it and its code does not reach `y`, and the turns do not nest.
const nestedTurns = {
  types: {
    P: { blocks: [], createFirst: false, producer: true },
    T: { blocks: ["T"], createFirst: false },
  },
  old: [
    { id: "p", type: "P", deps: [] },
    { id: "y", type: "T", deps: [{ ...n("p"), credential: true }] },
    { id: "e", type: "T", deps: [n("y")] },
    { id: "d", type: "T", deps: [n("e"), { ...n("p"), credential: true }] },
  ],
  next: [
    { id: "p", type: "P", deps: [] },
    { id: "y", type: "T", deps: [{ ...n("p"), credential: true }] },
    { id: "e", type: "T", deps: [] },
    { id: "d", type: "T", deps: [{ ...n("p"), credential: true }] },
  ],
  forced: ["y"],
} satisfies Scenario;

// Nested turns whose loop the chains of record writers hid, from the random
// graphs with credentials (seed 1019, index 6994, as the generator drew them
// before sources), reduced. `x4` moves away from `x3` in code, so it is
// applied before x3's delete. When only a record that uses `x3` directly
// could be applied before its delete, `x5` was deleted first, and x2's
// chain nested x4's turn inside x3's. The graph with that loop has no
// topological order, so the chain of x1's record writers, `del-for:x1:x0`
// and `obtain:x1:x2`, followed no order and closed a second loop with no
// "apply before" pair on it. The build then left out x0's cascade, and
// deploy failed x0's replace. Once the record writers were chained after
// the loop check, the fallback deleted `x4` first as well. Now `x5`, which
// reaches `x3` in state through `x4`, is applied before x3's delete too,
// and the turns do not nest.
const chainHidesPair = {
  types: {
    T0: { blocks: ["T2"], producer: true },
    T1: { blocks: [], producer: true },
    T2: { blocks: ["T0"] },
  },
  old: [
    { id: "x0", type: "T2", deps: [] },
    { id: "x1", type: "T0", deps: [n("x0")] },
    { id: "x2", type: "T1", deps: [] },
    { id: "x3", type: "T0", deps: [] },
    { id: "x4", type: "T2", deps: [n("x3")] },
    { id: "x5", type: "T0", deps: [n("x4")] },
  ],
  next: [
    { id: "x1", type: "T0", deps: [] },
    { id: "x2", type: "T1", deps: [{ ...k("x1"), credential: true }] },
    { id: "x5", type: "T0", deps: [] },
    { id: "x3", type: "T0", deps: [{ ...n("x2"), credential: true }] },
    { id: "x0", type: "T2", deps: [n("x3")] },
    { id: "x4", type: "T2", deps: [{ ...k("x2"), credential: true }] },
  ],
  forced: ["x0"],
} satisfies Scenario;

describe("plan and deploy", () => {
  it("show the delete of an orphan in a cascade that the sweep would keep", async () => {
    // Deploy cannot find the class of o, so the sweep keeps o, d and k. But d
    // blocks the delete of y, so the replace of y deletes d before the sweep.
    const world = defineWorld({
      Y: { blocks: [] },
      D: { blocks: ["Y"] },
      K: { blocks: [] },
      O: { blocks: [] },
    });
    const runtime = createRuntime({ registry: world.registry });
    await runtime.deploy(
      "old",
      world.declare(
        [
          { id: "y", type: "Y", deps: [] },
          { id: "d", type: "D", deps: [n("y")] },
          { id: "k", type: "K", deps: [] },
          { id: "o", type: "O", deps: [n("d"), n("k")] },
        ],
        {},
      ),
    );
    const { type } = (await runtime.state.get("o"))!;
    world.registry.delete(type as any);
    world.calls.length = 0;
    const next = () =>
      world.declare([{ id: "y", type: "Y", deps: [] }], { y: "/new/" });

    const plan = await createPlan({
      resources: next(),
      state: runtime.state,
      app: "shop",
      stage: "prod",
      registry: world.registry,
    });
    await runtime.deploy("next", next());

    expect(
      plan.nodes.map(({ id, decision }) => `${decision} ${id}`).sort(),
    ).toEqual([
      "delete-orphan d",
      "keep-orphan k",
      "keep-orphan o",
      "replace y",
    ]);
    expect(world.calls).toEqual(["delete d", "delete y", "create y"]);
    runtime.close();
  });

  it("replace the same resources when a producer's credential can rotate", async () => {
    // c2 moves away from c1 in code, and blocks c1's delete in state. Deploy
    // updates c2 before it replaces c1, and plan must say so.
    const types = { P: { blocks: [], producer: true }, C: { blocks: ["C"] } };
    const secret = (id: string) => ({ ...n(id), credential: true });
    const world = defineWorld(types);
    const runtime = createRuntime({ registry: world.registry });
    await runtime.deploy(
      "old",
      world.declare(
        [
          { id: "p", type: "P", deps: [] },
          { id: "c1", type: "C", deps: [secret("p")] },
          { id: "c2", type: "C", deps: [secret("p"), n("c1")] },
        ],
        {},
      ),
    );
    const next: CodeResource[] = [
      { id: "p", type: "P", deps: [] },
      { id: "c1", type: "C", deps: [secret("p")] },
      { id: "c2", type: "C", deps: [secret("p")] },
    ];
    const plan = await createPlan({
      resources: world.declare(next, { c1: "/new/" }),
      state: runtime.state,
      app: "shop",
      stage: "prod",
      registry: world.registry,
    });
    world.calls.length = 0;
    await runtime.nextProcess("next", world.declare(next, { c1: "/new/" }));

    expect(plan.nodes.find((node) => node.id === "c2")).not.toHaveProperty(
      "replacedDependency",
    );
    expect(world.calls).not.toContain("delete c2");
    expect(world.mismatches(next, { c1: "/new/" })).toEqual([]);
    runtime.close();
  });

  it("replace the same resources when a consumer of a producer's chain reaches the replaced resource in state only through another record", async () => {
    const { types, old, next } = nestedTurns;
    const paths = { y: "/new/" };
    const world = defineWorld(types);
    const runtime = createRuntime({ registry: world.registry });
    await runtime.deploy("old", world.declare(old, {}));
    const plan = await createPlan({
      resources: world.declare(next, paths),
      state: runtime.state,
      app: "shop",
      stage: "prod",
      registry: world.registry,
    });
    world.calls.length = 0;
    await runtime.nextProcess("next", world.declare(next, paths));

    expect(
      plan.nodes
        .filter(({ decision }) => decision === "replace")
        .map(({ id }) => id)
        .sort(),
    ).toEqual(["y"]);
    expect(world.calls).toEqual(
      expect.arrayContaining(["update d", "delete y", "create y"]),
    );
    expect(world.calls).not.toContain("delete d");
    expect(world.mismatches(next, paths)).toEqual([]);
    runtime.close();
  });

  it("replace the same resources when nested turns sit beside a chain of record writers", async () => {
    const { types, old, next } = chainHidesPair;
    const paths = { x0: "/new/" };
    const world = defineWorld(types);
    const runtime = createRuntime({ registry: world.registry });
    await runtime.deploy("old", world.declare(old, {}));
    const plan = await createPlan({
      resources: world.declare(next, paths),
      state: runtime.state,
      app: "shop",
      stage: "prod",
      registry: world.registry,
    });
    world.calls.length = 0;
    await runtime.nextProcess("next", world.declare(next, paths));

    expect(
      plan.nodes
        .filter(({ decision }) => decision === "replace")
        .map(({ id }) => id)
        .sort(),
    ).toEqual(["x0", "x2", "x4"]);
    expect(world.calls).toEqual(
      expect.arrayContaining(["delete x0", "create x0", "delete x4"]),
    );
    expect(world.mismatches(next, paths)).toEqual([]);
    runtime.close();
  });

  it("rotate no credential of a producer that is deleted first for a replace, and plan keeps its outputs unknown", async () => {
    // p blocks y's delete, so deploy deletes p first and creates it again,
    // with a new key for c.
    const types = {
      Y: { blocks: [] },
      P: { blocks: ["Y"], producer: true },
      C: { blocks: [] },
    };
    const world = defineWorld(types);
    const runtime = createRuntime({ registry: world.registry });
    const old: CodeResource[] = [
      { id: "y", type: "Y", deps: [] },
      { id: "p", type: "P", deps: [n("y")] },
    ];
    await runtime.deploy("old", world.declare(old, {}));
    const next: CodeResource[] = [
      ...old,
      { id: "c", type: "C", deps: [{ ...n("p"), credential: true }] },
    ];
    const plan = await createPlan({
      resources: world.declare(next, { y: "/new/" }),
      state: runtime.state,
      app: "shop",
      stage: "prod",
      registry: world.registry,
    });
    world.calls.length = 0;
    await runtime.nextProcess("next", world.declare(next, { y: "/new/" }));

    expect(plan.nodes.find((node) => node.id === "p")).toMatchObject({
      decision: "replace",
      replacedDependency: "y",
    });
    expect(plan.nodes.find((node) => node.id === "p")).not.toHaveProperty(
      "rotates",
    );
    expect(world.calls).not.toContain("rotate p");
    expect(world.mismatches(next, { y: "/new/" })).toEqual([]);
    runtime.close();
  });
});

describe("credentials of producers that share a consumer", () => {
  const takes = (id: string) => ({ ...n(id), credential: true });
  const types = {
    P: { blocks: [], producer: true },
    T: { blocks: [] },
  };

  /**
   * Deploys `old`, then `next` in a new process, which holds no key, with
   * `forced` replaced. Returns the error of the second deploy and what the
   * cloud does not match.
   */
  async function deployNext(
    old: CodeResource[],
    next: CodeResource[],
    forced: string[],
  ) {
    const world = defineWorld(types);
    const runtime = createRuntime({ registry: world.registry });
    const paths = Object.fromEntries(forced.map((id) => [id, "/new/"]));
    try {
      await runtime.deploy("old", world.declare(old, {}));
      world.calls.length = 0;
      const error = await runtime
        .nextProcess("next", world.declare(next, paths))
        .then(() => undefined)
        .catch((error: unknown) => (error as Error).message);
      return {
        error,
        mismatches: world.mismatches(next, paths),
        calls: world.calls,
      };
    } finally {
      runtime.close();
    }
  }

  describe("when the cloud refuses a delete after the rotation", () => {
    it.each([
      {
        name: "the replaced consumer",
        code: [{ id: "b", type: "T", value: "1", deps: [takes("p")] }],
        refused: "b",
      },
      {
        name: "a consumer after the replaced one",
        code: [
          { id: "b", type: "T", value: "1", deps: [takes("p")] },
          { id: "c", type: "T", value: "1", deps: [takes("p"), n("b")] },
        ],
        refused: "b",
      },
      {
        name: "a consumer whose blocking resource stays",
        code: [
          { id: "b", type: "T", value: "1", deps: [takes("p")] },
          { id: "guard", type: "Guard", deps: [n("b")] },
        ],
        refused: "guard",
      },
    ] satisfies { name: string; code: CodeResource[]; refused: string }[])(
      "gives the new key, and nothing else, to $name",
      async ({ code, refused }) => {
        const world = defineWorld({
          ...types,
          Guard: { blocks: ["T"] },
        });
        const runtime = createRuntime({ registry: world.registry });
        const old: CodeResource[] = [
          { id: "p", type: "P", deps: [] },
          { id: "a", type: "T", deps: [takes("p")] },
          ...code,
        ];
        const next = old.map((resource) =>
          resource.value ? { ...resource, value: "2" } : resource,
        );
        const paths = { b: "/new/" };
        try {
          await runtime.deploy("old", world.declare(old, {}));
          for (const id of ["next", "again"]) {
            world.calls.length = 0;
            world.failing.add(`delete ${refused}`);
            await expect(
              runtime.nextProcess(id, world.declare(next, paths)),
            ).rejects.toThrow(`delete ${refused} failed`);
            expect(world.calls).toContain("rotate p");
            expect(world.revokedHeld(next, new Set())).toEqual([]);
            expect(world.live.get("b")).toMatchObject({
              path: "/",
              value: "1",
            });
          }
          await runtime.nextProcess("last", world.declare(next, paths));
          expect(world.mismatches(next, paths)).toEqual([]);
        } finally {
          runtime.close();
        }
      },
    );

    it("sends every key again when an earlier update has no recorded outcome", async () => {
      const world = defineWorld({
        ...types,
        S: { blocks: [], producer: true, source: true },
      });
      const runtime = createRuntime({ registry: world.registry });
      const { state } = runtime;
      const code: CodeResource[] = [
        { id: "s", type: "S", deps: [] },
        { id: "p", type: "P", deps: [] },
        { id: "b", type: "T", deps: [takes("p")] },
        { id: "c", type: "T", deps: [takes("s"), takes("p"), n("b")] },
      ];
      try {
        await runtime.deploy("old", world.declare(code, {}));
        world.live.get("c")!.secrets = world.live
          .get("c")!
          .secrets.map((key) => key.replace("s#source", "s#earlier"));
        expect(world.revokedHeld(code, new Set())).toEqual([
          "c holds s#earlier",
        ]);
        const record = (await state.get("c"))!;
        await runtime.stores
          .store(resourceStateStore, state.storeId("c"))
          .update(() => ({
            ...record,
            group: null,
            pendingUpdate: { dependsOn: [], fields: ["secrets"] },
          }));

        world.failing.add("delete b");
        await expect(
          runtime.nextProcess("next", world.declare(code, { b: "/new/" })),
        ).rejects.toThrow("delete b failed");
        expect(world.revokedHeld(code, new Set())).toEqual([]);
      } finally {
        runtime.close();
      }
    });

    it("renews a binding the refused replacement would have dropped", async () => {
      const world = defineWorld(types);
      const runtime = createRuntime({ registry: world.registry });
      const p = { id: "p", type: "P", deps: [] };
      const b = { id: "b", type: "T", deps: [takes("p")] };
      const next = [p, { ...b, id: "a" }, { ...b, deps: [] }];
      try {
        await runtime.deploy("old", world.declare([p, b], {}));
        world.failing.add("delete b");
        await expect(
          runtime.nextProcess("next", world.declare(next, { b: "/new/" })),
        ).rejects.toThrow("delete b failed");
        expect(world.calls).toContain("rotate p");
        expect(world.calls).toContain("update b");
        expect(world.revokedHeld(next, new Set())).toEqual([]);
      } finally {
        runtime.close();
      }
    });

    it.each(["guarded", "uncertain"])(
      "warns instead of writing through a %s delete",
      async (reason) => {
        const world = defineWorld(types, {
          before(op) {
            if (op === "delete" && reason === "uncertain") {
              throw new Error("delete timed out");
            }
          },
          after() {},
        });
        const runtime = createRuntime({ registry: world.registry });
        const code = [
          { id: "p", type: "P", deps: [] },
          { id: "b", type: "T", deps: [takes("p")] },
        ];
        try {
          await runtime.deploy("old", world.declare(code, {}));
          const next = world.declare(code, { b: "/new/" });
          if (reason === "guarded") {
            Object.defineProperty(next[1], "rejectChange", {
              value: (
                _before: unknown,
                _after: unknown,
                { replace }: { replace: boolean },
              ) => (replace ? undefined : "update forbidden"),
            });
            world.failing.add("delete b");
          }
          await expect(runtime.nextProcess("next", next)).rejects.toThrow(
            /delete/,
          );
          expect(world.calls).toContain("rotate p");
          expect(world.calls).not.toContain("update b");
          expect(runtime.events).toContainEqual(
            expect.objectContaining({
              event: "reconciler.credential.not-renewed",
              resourceId: "b",
            }),
          );
        } finally {
          runtime.close();
        }
      },
    );

    it("warns when the consumer cannot take the new key", async () => {
      const world = defineWorld(types);
      const runtime = createRuntime({ registry: world.registry });
      const code: CodeResource[] = [
        { id: "p", type: "P", deps: [] },
        { id: "b", type: "T", deps: [takes("p")] },
      ];
      try {
        await runtime.deploy("old", world.declare(code, {}));
        world.failing.add("delete b").add("update b");
        await expect(
          runtime.nextProcess("next", world.declare(code, { b: "/new/" })),
        ).rejects.toThrow("delete b failed");
        expect(runtime.events).toContainEqual(
          expect.objectContaining({
            event: "reconciler.credential.not-renewed",
            resourceId: "b",
            message: expect.stringContaining("update b failed"),
          }),
        );
      } finally {
        runtime.close();
      }
    });
  });

  it("refreshes a consumer of two producers once, with both new keys, after a later consumer rotates both", async () => {
    // `d` is replaced, so its create receives both keys, and both rotate in
    // d's turn. A refresh of `c` with one new key and the other key as `c`
    // has it would send a key that the other rotation revoked.
    const consumer = { id: "c", type: "T", deps: [takes("p1"), takes("p2")] };
    const code: CodeResource[] = [
      { id: "p1", type: "P", deps: [] },
      { id: "p2", type: "P", deps: [] },
      consumer,
      { ...consumer, id: "d" },
    ];
    const result = await deployNext(code, code, ["d"]);

    expect(result.error).toBeUndefined();
    expect(result.mismatches).toEqual([]);
    expect(result.calls.filter((call) => call === "update c")).toHaveLength(1);
  });

  it("refreshes a consumer of two producers before a later turn rotates the other producer's key", async () => {
    // `d` rotates p1's key and `e` rotates p2's. The refresh of `c` after
    // d's turn sends p2's key as `c` has it, so e's rotation must wait for
    // it.
    const code: CodeResource[] = [
      { id: "p1", type: "P", deps: [] },
      { id: "p2", type: "P", deps: [] },
      { id: "b1", type: "T", deps: [takes("p1")] },
      { id: "b2", type: "T", deps: [takes("p1"), n("b1")] },
      { id: "c", type: "T", deps: [takes("p1"), takes("p2"), n("b2")] },
      { id: "d", type: "T", deps: [takes("p1"), n("c")] },
      { id: "e", type: "T", deps: [takes("p2"), n("c")] },
    ];
    const result = await deployNext(code, code, ["d", "e"]);

    expect(result.error).toBeUndefined();
    expect(result.mismatches).toEqual([]);
  });

  it("rotates nothing for a consumer whose turn has a producer with an earlier consumer that failed, and leaves the consumer blocked", async () => {
    // The update of `a` fails, so p1's obtain node in b's turn may not
    // rotate. A rotation of p2 in that turn would revoke the key that `b`
    // still holds, while `b` stays blocked by p1.
    const old: CodeResource[] = [
      { id: "p1", type: "P", deps: [] },
      { id: "p2", type: "P", deps: [] },
      { id: "d", type: "T", deps: [takes("p2")] },
      { id: "a", type: "T", deps: [takes("p1")] },
      { id: "b", type: "T", deps: [takes("p1"), takes("p2")] },
    ];
    const next = old.map((resource) =>
      resource.id === "a"
        ? { ...resource, deps: [...resource.deps, n("p2")] }
        : resource,
    );
    const world = defineWorld(types);
    const runtime = createRuntime({ registry: world.registry });
    const paths = { b: "/new/" };
    try {
      await runtime.deploy("old", world.declare(old, {}));
      world.calls.length = 0;
      world.failing.add("update a");
      await expect(
        runtime.nextProcess("next", world.declare(next, paths)),
      ).rejects.toThrow("b (after a)");

      expect(world.calls).not.toContain("rotate p1");
      expect(world.calls).not.toContain("rotate p2");
      expect(world.revokedHeld(next, new Set())).toEqual([]);

      await runtime.nextProcess("again", world.declare(next, paths));
      expect(world.mismatches(next, paths)).toEqual([]);
    } finally {
      runtime.close();
    }
  });

  it("refreshes an earlier consumer with the key that a turn rotated, when another obtain node of the turn fails", async () => {
    // Both keys rotate in b's turn, and p1's rotation fails while p2's
    // runs. p2's rotation revokes the key that `d` holds, so `d` must
    // still be refreshed.
    const code: CodeResource[] = [
      { id: "p1", type: "P", deps: [] },
      { id: "p2", type: "P", deps: [] },
      { id: "d", type: "T", deps: [takes("p2")] },
      { id: "b", type: "T", deps: [takes("p1"), takes("p2")] },
    ];
    const world = defineWorld(types);
    const runtime = createRuntime({ registry: world.registry });
    const paths = { b: "/new/" };
    try {
      await runtime.deploy("old", world.declare(code, {}));
      world.calls.length = 0;
      world.failing.add("rotate p1");
      await expect(
        runtime.nextProcess("next", world.declare(code, paths)),
      ).rejects.toThrow();

      expect(world.calls).toContain("rotate p2");
      expect(world.calls).not.toContain("rotate p1");
      expect(world.revokedHeld(code, new Set(["b"]))).toEqual([]);
    } finally {
      runtime.close();
    }
  });
});

describe("deletes that deploy cannot order", () => {
  it("fails, before any change, the replace of a resource whose blocking records block each other's delete through a retired instance that an earlier deploy left", async () => {
    const types = {
      Y: { blocks: [] },
      D: { blocks: ["Y", "E"], createFirst: true },
      E: { blocks: ["D"] },
      Z: { blocks: [] },
    };
    const world = defineWorld(types);
    const runtime = createRuntime({ registry: world.registry });
    await runtime.deploy(
      "v0",
      world.declare(
        [
          { id: "y", type: "Y", deps: [] },
          { id: "e", type: "E", deps: [] },
          { id: "d", type: "D", deps: [k("e"), k("y")] },
        ],
        {},
      ),
    );
    // d is replaced create-first, and e moves to the replacement. z fails,
    // so the cleanup does not run, and d keeps its retired instance, which
    // uses e and y.
    world.failing.add("create z");
    await expect(
      runtime.deploy(
        "v1",
        world.declare(
          [
            { id: "y", type: "Y", deps: [] },
            { id: "d", type: "D", deps: [] },
            { id: "e", type: "E", deps: [n("d")] },
            { id: "z", type: "Z", deps: [] },
          ],
          {},
        ),
      ),
    ).rejects.toThrow("create z failed");
    await runtime.abandon("v1");
    world.calls.length = 0;

    // Replacing y deletes d's retired instance and e first. e uses d, and
    // d's retired instance uses e.
    const next = () =>
      world.declare(
        [
          { id: "y", type: "Y", deps: [] },
          { id: "d", type: "D", deps: [] },
        ],
        { y: "/new/" },
      );
    const message =
      "Deploy cannot order the changes to d and e for a delete-first replace of y";
    const planned = createPlan({
      resources: next(),
      state: runtime.state,
      app: "shop",
      stage: "prod",
      registry: world.registry,
    });
    await expect(planned).rejects.toThrow(message);
    const error = await runtime
      .deploy("v2", next())
      .catch((error: unknown) => error);

    // Not the class with which the graph refuses a whole deploy, as deploy
    // fails only the replace, but that error is the cause.
    expect(ResourceCycleError.is(error)).toBe(false);
    expect(ResourceCycleError.is((error as Error).cause)).toBe(true);
    expect((error as Error).message).toContain(message);
    expect(world.calls).toEqual([]);
    runtime.close();
  });

  it("fails only the replace whose search for pairs to switch reaches its limit, deploys the rest, and converges on the next deploy", async () => {
    const message =
      "Deploy cannot order the changes to a0, a1, a2, a3, a4, a5, a6, a7 and a8 for a delete-first replace of a0 and a7: " +
      "by their records in state, they block each other's deletes in a loop, and deploy gave up after it built 1000 graphs";
    const { types, old, next, forced } = overSearchLimit;
    const world = defineWorld(types);
    const runtime = createRuntime({ registry: world.registry });
    const paths = Object.fromEntries(forced.map((id) => [id, "/new/"]));
    await runtime.deploy("old", world.declare(old, {}));
    world.calls.length = 0;
    await expect(
      createPlan({
        resources: world.declare(next, paths),
        state: runtime.state,
        app: "shop",
        stage: "prod",
        registry: world.registry,
      }),
    ).rejects.toThrow(message);
    const error = await runtime
      .deploy("next", world.declare(next, paths))
      .catch((error: unknown) => error);

    // a8 uses a0, so it is left as it is. The chain of four is ordered.
    expect(error).toMatchObject({
      name: "ResourcesFailedError",
      failed: [{ resourceId: "a0", message: expect.stringContaining(message) }],
      blocked: [expect.objectContaining({ resourceId: "a8" })],
    });
    expect(
      world
        .mismatches(next, paths)
        .filter((problem) => !/^a[08] /.test(problem)),
    ).toEqual([]);
    // The other records of the chain have moved away, so the next search
    // stays within its limit.
    await runtime.abandon("next");
    await runtime.deploy("again", world.declare(next, paths));
    expect(world.mismatches(next, paths)).toEqual([]);
    runtime.close();
  }, 120_000);
});

// States that a failed deploy leaves, from the random scenarios of the
// investigation "deploy after failure", with mulberry32 seeds and the index
// of each scenario.
describe("deploys after a failed deploy", () => {
  /**
   * Deploys `scenario.old`, then `scenario.next` with `failure`, and then
   * the next code again, with the paths of `extra` too, until a deploy
   * succeeds, at most three times. Returns the calls of the failed deploy
   * and the errors of the deploys after it.
   */
  async function deployAfterFailure(
    scenario: Scenario,
    failure: { op: Op; rid: string },
    extra: Record<string, string> = {},
  ) {
    const { world, runtime, paths, next, error } = await deployScenario(
      scenario,
      failure,
    );
    expect(world.failing.size).toBe(0);
    expect(error).toBeDefined();
    const failed = [...world.calls];
    await runtime.abandon("next");
    Object.assign(paths, extra);
    const errors: string[] = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      const again = await runtime
        .deploy(`again${attempt}`, next())
        .then(() => undefined)
        .catch((error: Error) => error);
      if (!again) break;
      errors.push(again.message);
      await runtime.abandon(`again${attempt}`);
    }
    return { world, runtime, paths, failed, errors };
  }

  // Seed 3, #154. Every type is replaced delete-first. In the old code, x2
  // uses x0 and blocks its delete. The next code replaces x2 and x3, drops
  // x2's edge to x0, and makes x0 use x4, which reaches x2 through x3.
  const newEdgeToStale: Scenario = {
    types: {
      T0: { blocks: ["T1", "T2"] },
      T1: { blocks: ["T2"] },
      T2: { blocks: ["T0"] },
      T3: { blocks: ["T1", "T4"] },
      T4: { blocks: ["T1"] },
    },
    old: [
      { id: "x0", type: "T0", deps: [] },
      { id: "x1", type: "T4", deps: [n("x0")] },
      { id: "x2", type: "T2", deps: [n("x0")] },
      { id: "x3", type: "T0", deps: [k("x2")] },
      { id: "x4", type: "T2", deps: [n("x3")] },
      { id: "x5", type: "T4", deps: [n("x2"), k("x3"), k("x4")] },
    ],
    next: [
      { id: "x2", type: "T2", deps: [] },
      { id: "x3", type: "T0", deps: [k("x2")] },
      { id: "x4", type: "T2", deps: [n("x3")] },
      { id: "x0", type: "T0", deps: [n("x4")] },
      { id: "x5", type: "T4", deps: [n("x2"), k("x3"), k("x4")] },
      { id: "x1", type: "T4", deps: [n("x4")] },
    ],
    forced: ["x2", "x3"],
  };

  it("holds back the update of a resource to a new dependency that reaches a record whose stale edge blocks its delete, so the deploy after a failure of that record converges", async () => {
    // x2's delete fails. Updating x0 to use x4 would then close the loop
    // x0 -> x4 -> x3 -> x2 -> x0 in the cloud, and every later deploy would
    // fail to delete x0 for x2's replace.
    const { world, runtime, paths, failed, errors } = await deployAfterFailure(
      newEdgeToStale,
      { op: "delete", rid: "x2" },
    );

    expect(failed).not.toContain("update x0");
    expect(errors).toEqual([]);
    expect(world.mismatches(newEdgeToStale.next, paths)).toEqual([]);
    runtime.close();
  });

  // `newEdgeToStale` with x2's stale edge to x0 going through z, which
  // keeps its edge to x0 in code. Only x2's apply removes x2's edge to z.
  const newEdgeThroughRecord: Scenario = {
    types: {
      ...newEdgeToStale.types,
      T2: { blocks: ["T0", "T5"] },
      T5: { blocks: ["T0"] },
    },
    old: [
      ...newEdgeToStale.old.map((resource) =>
        resource.id === "x2" ? { ...resource, deps: [n("z")] } : resource,
      ),
      { id: "z", type: "T5", deps: [n("x0")] },
    ],
    next: [...newEdgeToStale.next, { id: "z", type: "T5", deps: [n("x0")] }],
    forced: newEdgeToStale.forced,
  };

  it("holds back the update of a resource to a new dependency that reaches a record whose stale edge blocks its delete through another record, so the deploy after a failure of that record converges", async () => {
    // Updating x0 to use x4 after x2's delete fails would close the loop
    // x0 -> x4 -> x3 -> x2 -> z -> x0.
    const { world, runtime, paths, failed, errors } = await deployAfterFailure(
      newEdgeThroughRecord,
      { op: "delete", rid: "x2" },
    );

    expect(failed).not.toContain("update x0");
    expect(errors).toEqual([]);
    expect(world.mismatches(newEdgeThroughRecord.next, paths)).toEqual([]);
    runtime.close();
  });

  // Seed 2, #2119. The failed deploy's only failure is the cleanup's delete
  // of x3's retired instance, which uses x2. x2 uses x3's replacement, and
  // x3's replacement uses x0. So the cascade of a delete-first replace of x0
  // would delete x2 and x3, and each blocks the other's delete.
  const unorderableCascade: Scenario = {
    types: {
      T0: { blocks: ["T1", "T2", "T3"] },
      T1: { blocks: ["T0", "T1", "T4"] },
      T2: { blocks: ["T0", "T1", "T3", "T4"], createFirst: true },
      T3: { blocks: ["T0", "T2"], createFirst: true },
      T4: { blocks: ["T0", "T2"], createFirst: true },
    },
    old: [
      { id: "x0", type: "T0", deps: [] },
      { id: "x1", type: "T0", deps: [] },
      { id: "x2", type: "T2", deps: [n("x0"), n("x1")] },
      { id: "x3", type: "T3", deps: [n("x2")] },
      { id: "x4", type: "T3", deps: [] },
      { id: "x5", type: "T3", deps: [k("x2"), k("x4")] },
    ],
    next: [
      { id: "x0", type: "T0", deps: [] },
      { id: "x4", type: "T3", deps: [] },
      { id: "x3", type: "T3", deps: [k("x0"), n("x4")] },
      { id: "x5", type: "T3", deps: [k("x4")] },
      { id: "x1", type: "T0", deps: [n("x4")] },
      { id: "x2", type: "T2", deps: [n("x1"), n("x3")] },
    ],
    forced: [],
  };
  const failedCleanup = { op: "delete", rid: "x3" } as const;

  it("deploys the code again after a failed cleanup leaves a cascade with no order, for a replace that the deploy does not decide", async () => {
    // x0 is the same in both versions of the code, so no deploy replaces it.
    const { world, runtime, paths, errors } = await deployAfterFailure(
      unorderableCascade,
      failedCleanup,
    );

    expect(errors).toEqual([]);
    expect(world.mismatches(unorderableCascade.next, paths)).toEqual([]);
    runtime.close();
  });

  it("fails only the replace whose cascade has no order, and what needs it, and changes the other resources", async () => {
    const { world, runtime } = await deployScenario(
      unorderableCascade,
      failedCleanup,
    );
    await runtime.abandon("next");
    world.calls.length = 0;
    // x0 is now replaced delete-first, and x4 create-first.
    const paths = { x0: "/new/", x4: "/new/" };
    const replacing = () => world.declare(unorderableCascade.next, paths);
    const message =
      "Deploy cannot order the changes to x2 and x3 for a delete-first replace of x0";
    await expect(
      createPlan({
        resources: replacing(),
        state: runtime.state,
        app: "shop",
        stage: "prod",
        registry: world.registry,
      }),
    ).rejects.toThrow(message);
    const error = await runtime
      .deploy("replace", replacing())
      .catch((error: unknown) => error);

    expect(error).toMatchObject({
      name: "ResourcesFailedError",
      failed: [{ resourceId: "x0", message: expect.stringContaining(message) }],
      blocked: expect.arrayContaining([
        expect.objectContaining({ resourceId: "x3" }),
      ]),
    });
    expect(world.calls).toContain("create x4");
    expect(world.calls).not.toContain("delete x0");
    // Without the replace of x0, the next deploy converges.
    await runtime.abandon("replace");
    const kept = { x4: "/new/" };
    await runtime.deploy("again", world.declare(unorderableCascade.next, kept));
    expect(world.mismatches(unorderableCascade.next, kept)).toEqual([]);
    runtime.close();
  });

  it("deletes, in the cleanup, a retired instance that a refused delete of an orphan in a loop of records would hold back", async () => {
    // Each T blocks the delete of a T that it uses, and is replaced
    // create-first.
    const world = defineWorld({ T: { blocks: ["T"], createFirst: true } });
    const runtime = createRuntime({ registry: world.registry });
    await runtime.deploy(
      "v1",
      world.declare(
        [
          { id: "a", type: "T", deps: [] },
          { id: "b", type: "T", deps: [n("a")] },
        ],
        {},
      ),
    );
    // Both are replaced, and the edge is turned around. The cleanup fails to
    // delete b's retired instance, so a's retired instance, which it uses,
    // stays too.
    world.failing.add("delete b");
    const paths = { a: "/new/", b: "/new/" };
    await expect(
      runtime.deploy(
        "v2",
        world.declare(
          [
            { id: "b", type: "T", deps: [] },
            { id: "a", type: "T", deps: [n("b")] },
          ],
          paths,
        ),
      ),
    ).rejects.toThrow("delete b failed");
    await runtime.abandon("v2");

    // a leaves the code. By records, the orphan a uses b, and b's retired
    // instance uses a. By instances, a's current instance uses b's current
    // one, and b's retired instance uses a's retired one. The orphan is
    // deleted first, and its retired instance is refused, as b's retired
    // instance uses it. b's retired instance is deleted anyway.
    const code: CodeResource[] = [{ id: "b", type: "T", deps: [] }];
    world.calls.length = 0;
    await expect(
      runtime.deploy("v3", world.declare(code, paths)),
    ).rejects.toThrow("a is in use by b");
    expect(world.calls).toEqual(["delete b"]);

    await runtime.abandon("v3");
    await runtime.deploy("v4", world.declare(code, paths));
    expect(world.mismatches(code, paths)).toEqual([]);
    runtime.close();
  });

  it("deploys again until two generations of retired instances that block each other by record, and not by instance, are deleted", async () => {
    // Seed 3, #1934, with x3 and x5 replaced again by the deploys after the
    // failure. x5's first retired instance uses x3's first, and x3's second
    // uses x5's second. The instances can be deleted in an order, but by
    // records x3 and x5 block each other.
    const scenario: Scenario = {
      types: {
        T0: { blocks: [] },
        T1: { blocks: ["T1", "T2"], createFirst: true },
        T2: { blocks: ["T1", "T2"] },
      },
      old: [
        { id: "x0", type: "T2", deps: [] },
        { id: "x1", type: "T2", deps: [] },
        { id: "x2", type: "T0", deps: [] },
        { id: "x3", type: "T1", deps: [n("x0"), n("x2")] },
        { id: "x4", type: "T2", deps: [n("x0"), k("x1")] },
        { id: "x5", type: "T1", deps: [k("x1"), n("x2"), n("x3")] },
        { id: "x6", type: "T1", deps: [n("x5")] },
      ],
      next: [
        { id: "x5", type: "T1", deps: [] },
        { id: "x3", type: "T1", deps: [n("x5")] },
        { id: "x2", type: "T0", deps: [] },
        { id: "x0", type: "T2", deps: [n("x5")] },
        { id: "x1", type: "T2", deps: [n("x0")] },
        { id: "x4", type: "T2", deps: [n("x0"), k("x2"), k("x5")] },
        { id: "x6", type: "T1", deps: [n("x1")] },
      ],
      forced: ["x3", "x6"],
    };
    const { world, runtime, paths, errors } = await deployAfterFailure(
      scenario,
      { op: "delete", rid: "x4" },
      { x3: "/third/", x5: "/third/" },
    );

    expect(errors).toHaveLength(1);
    expect(world.mismatches(scenario.next, paths)).toEqual([]);
    runtime.close();
  });
});

describe("destroy after a failed deploy", () => {
  it("blocks the delete of a record after the delete of a dependent that state records fails, when only an edge in code closes the loop", async () => {
    // A B blocks the delete of the A that it uses, so destroy deletes b
    // before a.
    const types = { A: { blocks: [] }, B: { blocks: ["A"] } };
    const world = defineWorld(types);
    const runtime = createRuntime({ registry: world.registry });
    try {
      await runtime.deploy(
        "old",
        world.declare(
          [
            { id: "a", type: "A", deps: [] },
            { id: "b", type: "B", deps: [n("a")] },
          ],
          {},
        ),
      );
      // The next code turns the edge around. b's update fails, so its
      // record still depends on a, and a, which waits for b, is not
      // updated. a's edge to b exists only in code.
      const next = world.declare(
        [
          { id: "b", type: "B", deps: [] },
          { id: "a", type: "A", deps: [n("b")] },
        ],
        {},
      );
      world.failing.add("update b");
      await expect(runtime.deploy("next", next)).rejects.toThrow(
        "update b failed",
      );
      await runtime.abandon("next");

      // The delete of b fails, so the delete of a must be blocked and not
      // tried. The cloud would refuse it, as b still uses a.
      world.failing.add("delete b");
      const error = await runtime
        .destroy("destroy", next)
        .catch((error: Error) => error.message);
      expect(error).toContain("a (after b)");
      expect(error).not.toContain("a is in use by b");
      expect([...world.live.values()].map(({ rid }) => rid).sort()).toEqual([
        "a",
        "b",
      ]);

      await runtime.destroy("again", next);
      expect(world.live.size).toBe(0);
    } finally {
      runtime.close();
    }
  });
});

describe("cycles that deploy refuses", () => {
  const cycle = (types: Record<string, TypeInfo>): Scenario => ({
    types,
    old: [],
    next: [
      { id: "p", type: "P", deps: [n("m")] },
      { id: "m", type: "M", deps: [n("p")] },
    ],
    forced: [],
  });

  it.each([
    {
      name: "members that block each other's delete",
      types: { P: { blocks: ["M"] }, M: { blocks: ["P"] } },
      message: "The resources p and m depend on each other",
    },
    {
      name: "a placeholder that blocks the delete of a member it takes a contribution from",
      types: { P: { blocks: ["M"] }, M: { blocks: [] } },
      message: "p takes contributions from m",
    },
  ])("refuses $name before any change", async ({ types, message }) => {
    const { world, runtime, error } = await deployScenario(cycle(types));

    expect(error).toMatchObject({ name: "ResourceCycleError" });
    expect((error as Error).message).toContain(message);
    expect(world.calls).toEqual([]);
    // The plan refuses it too.
    await expect(
      createPlan({
        resources: world.declare(cycle(types).next, {}),
        state: runtime.state,
        app: "shop",
        stage: "prod",
      }),
    ).rejects.toThrow(message);
    runtime.close();
  });
});

describe("buildApplyGraph", () => {
  function record(
    id: string,
    type: string,
    dependsOn: string[],
    retired: string[][] = [],
  ): StateNode {
    return {
      version: 1,
      id,
      type: `test/apply-graph/${type}`,
      provider: "test",
      config: {},
      params: {},
      output: {},
      dependsOn,
      lastOperation: "create",
      lastOperationAt: "2026-01-01T00:00:00.000Z",
      ...(retired.length > 0
        ? {
            retired: retired.map((edges) => ({
              params: {},
              output: {},
              dependsOn: edges,
            })),
          }
        : {}),
    } as StateNode;
  }

  /**
   * Builds the graph of `code`, with records whose edges are those of
   * `state`. `pending` has the edges of an update whose outcome was not
   * recorded.
   */
  function graphOf(
    types: Record<string, TypeInfo>,
    code: CodeResource[],
    state: Record<
      string,
      {
        type: string;
        edges: string[];
        retired?: string[][];
        pending?: string[];
      }
    >,
    credentials?: CredentialConsumers[],
  ) {
    const world = defineWorld(types);
    const resources = world.declare(code, {});
    return buildApplyGraph({
      units: orderDeployUnits(resources),
      records: Object.entries(state).map(
        ([id, { type, edges, retired, pending }]) => ({
          ...record(id, type, edges, retired),
          ...(pending && {
            pendingUpdate: { dependsOn: pending, fields: ["link"] },
          }),
        }),
      ),
      registry: world.registry as ResourceRegistry,
      credentials,
    });
  }
  const stateOf = (code: CodeResource[]) =>
    Object.fromEntries(
      code.map(({ id, type, deps }) => [
        id,
        { type, edges: deps.map((dep) => dep.id) },
      ]),
    );
  const afterOf = (graph: ReturnType<typeof graphOf>, id: string) =>
    graph.nodes.find((node) => node.id === id)?.after;
  /** The records that the `del-for` nodes for `replaced` delete, by ID. */
  const cascadeOf = (graph: ReturnType<typeof graphOf>, replaced: string) =>
    graph.nodes
      .filter((node) => node.kind === "del-for" && node.replaced === replaced)
      .map(({ resourceId, retiredOnly }) => ({
        id: resourceId,
        retiredOnly: Boolean(retiredOnly),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  const position = (graph: ReturnType<typeof graphOf>, id: string) =>
    graph.nodes.findIndex((node) => node.id === id);
  /** Whether node `id` waits for node `earlier`, through any edges. */
  const waitsFor = (
    graph: ReturnType<typeof graphOf>,
    id: string,
    earlier: string,
  ): boolean =>
    (afterOf(graph, id) ?? []).some(
      (edge) => edge.id === earlier || waitsFor(graph, edge.id, earlier),
    );

  it("gives each resource a decide, replace-delete and apply node, in a topological order", () => {
    const graph = graphOf(real, bucketCode, {});

    expect(graph.nodes.map((node) => node.id)).toEqual([
      "decide:bucket",
      "replace-delete:bucket",
      "apply:bucket",
      "decide:domain",
      "replace-delete:domain",
      "apply:domain",
      "decide:rule",
      "replace-delete:rule",
      "apply:rule",
      "decide:public",
      "replace-delete:public",
      "apply:public",
    ]);
    expect(afterOf(graph, "decide:domain")).toEqual([
      { id: "apply:bucket", kind: "dependency" },
    ]);
    expect(afterOf(graph, "apply:domain")).toEqual([
      { id: "decide:domain", kind: "sequence" },
      { id: "replace-delete:domain", kind: "sequence" },
    ]);
  });

  it("deletes the records that block a resource's delete in a node for each, before its replace-delete", () => {
    const graph = graphOf(real, bucketCode, stateOf(bucketCode));

    expect(cascadeOf(graph, "bucket")).toEqual([
      { id: "domain", retiredOnly: false },
      { id: "public", retiredOnly: false },
      { id: "rule", retiredOnly: false },
    ]);
    expect(afterOf(graph, "replace-delete:bucket")).toEqual(
      expect.arrayContaining([
        { id: "del-for:domain:bucket", kind: "sequence" },
        { id: "del-for:rule:bucket", kind: "sequence" },
        { id: "del-for:public:bucket", kind: "sequence" },
      ]),
    );
    // The dependent decides after the node that may delete its record.
    expect(afterOf(graph, "decide:domain")).toEqual(
      expect.arrayContaining([
        { id: "del-for:domain:bucket", kind: "ordering" },
      ]),
    );
    expect(afterOf(graph, "del-for:domain:bucket")).toEqual([
      { id: "decide:bucket", kind: "sequence" },
    ]);
  });

  it("chains the delete nodes of a record that blocks several resources, and deletes it after the records that block it", () => {
    // An Api that is replaced create-first has no cascade.
    const graph = graphOf(
      { ...real, Api: { blocks: [] } },
      apiCode,
      stateOf(apiCode),
    );

    // r1 blocks api, int1 and auth, and int1 and auth block api.
    expect(cascadeOf(graph, "api").map(({ id }) => id)).toEqual([
      "auth",
      "int1",
      "int2",
      "r1",
      "r2",
      "stage",
    ]);
    expect(cascadeOf(graph, "int1")).toEqual([
      { id: "r1", retiredOnly: false },
    ]);
    expect(afterOf(graph, "del-for:int1:api")).toEqual(
      expect.arrayContaining([{ id: "del-for:r1:api", kind: "sequence" }]),
    );
    const r1Deletes = graph.nodes
      .filter((node) => node.kind === "del-for" && node.resourceId === "r1")
      .map((node) => node.id);
    expect(r1Deletes).toHaveLength(3);
    for (const [index, id] of r1Deletes.entries()) {
      if (index === 0) continue;
      expect(afterOf(graph, id)).toEqual(
        expect.arrayContaining([
          { id: r1Deletes[index - 1], kind: "ordering" },
        ]),
      );
    }
  });

  it("builds no cascade for a create-first replace, and does not refuse it", () => {
    // `d` and `e` block each other's delete and that of `y`, as in the test
    // of a retired instance below, where the replace of `y` has no order.
    const types = {
      Y: { blocks: [], createFirst: true },
      D: { blocks: ["Y", "E"], createFirst: true },
      E: { blocks: ["D"] },
    };
    const code: CodeResource[] = [
      { id: "y", type: "Y", deps: [] },
      { id: "d", type: "D", deps: [] },
    ];
    const graph = graphOf(types, code, {
      y: { type: "Y", edges: [] },
      d: { type: "D", edges: [], retired: [["e", "y"]] },
      e: { type: "E", edges: ["d"] },
    });

    expect(graph.nodes.filter(({ kind }) => kind === "del-for")).toEqual([]);
    expect([...graph.unorderable.keys()]).toEqual([]);
  });

  // The old code has `slow` use `y`, and its type blocks y's delete. The
  // next code no longer does. `reader` uses `y` in both.
  it("changes a resource that uses a create-first one while a resource that no longer uses it is still updating", async () => {
    const types: Record<string, TypeInfo> = {
      Y: { blocks: [], createFirst: true },
      Slow: { blocks: ["Y"] },
      R: { blocks: [] },
    };
    const code = (slow: string, reader: string): CodeResource[] => [
      { id: "y", type: "Y", deps: [] },
      { id: "z", type: "R", deps: [] },
      { id: "slow", type: "Slow", deps: [n(slow)] },
      {
        id: "reader",
        type: "R",
        deps: [n("y"), ...(reader ? [n(reader)] : [])],
      },
    ];
    const world = defineWorld(types);
    const runtime = createRuntime({ registry: world.registry });
    await runtime.deploy("old", world.declare(code("y", ""), {}));
    world.calls.length = 0;
    let release!: () => void;
    world.held.set("update slow", new Promise((done) => (release = done)));
    const deploy = runtime.deploy("next", world.declare(code("z", "z"), {}));
    try {
      await vi.waitFor(() => expect(world.calls).toContain("update reader"));
      expect(world.calls).not.toContain("update slow");
    } finally {
      release();
      await deploy;
      runtime.close();
    }
    expect(world.calls).toEqual(["update reader", "update slow"]);
  });

  it("follows the edges of a retired instance, and applies a record that code moved away before the delete", () => {
    const graph = graphOf(real, repointed, {
      ...stateOf(apiCode),
      int1: { type: "Integration", edges: ["api", "fn"] },
    });

    // In code, r1 uses int2, but its record still uses int1. r1 is applied
    // before int1's delete, which moves it away.
    expect(cascadeOf(graph, "int1")).toEqual([{ id: "r1", retiredOnly: true }]);
    expect(waitsFor(graph, "replace-delete:int1", "apply:r1")).toBe(true);
    const retired = graphOf(real, bucketCode, {
      bucket: { type: "Bucket", edges: [] },
      domain: { type: "Domain", edges: [], retired: [["bucket"]] },
    });
    expect(cascadeOf(retired, "bucket")).toEqual([
      { id: "domain", retiredOnly: false },
    ]);
  });

  it("deletes only the retired instances of a record that is applied before the resource it blocks decides", () => {
    // In code, y depends on d. d's record still uses y, so its delete blocks
    // y's, but d is applied before y decides, with its edges in code.
    const graph = graphOf(
      { Y: { blocks: [] }, D: { blocks: ["Y"], createFirst: true } },
      [
        { id: "d", type: "D", deps: [] },
        { id: "y", type: "Y", deps: [n("d")] },
      ],
      { y: { type: "Y", edges: [] }, d: { type: "D", edges: ["y"] } },
    );

    expect(cascadeOf(graph, "y")).toEqual([{ id: "d", retiredOnly: true }]);
    expect(afterOf(graph, "del-for:d:y")).toEqual(
      expect.arrayContaining([
        { id: "decide:y", kind: "sequence" },
        { id: "apply:d", kind: "sequence" },
      ]),
    );
    expect(position(graph, "apply:d")).toBeLessThan(
      position(graph, "del-for:d:y"),
    );
  });

  it("deletes the retired instances of a placeholder before its second phase, which reads and writes the same record", () => {
    const graph = graphOf(placeholderRetired.types, placeholderRetired.next, {
      y: { type: "Y", edges: [] },
      p: { type: "P", edges: ["m"], retired: [["y"]] },
      m: { type: "M", edges: ["p"] },
    });

    expect(cascadeOf(graph, "y")).toEqual([{ id: "p", retiredOnly: true }]);
    expect(afterOf(graph, "full-decide:p")).toContainEqual({
      id: "del-for:p:y",
      kind: "ordering",
    });
  });

  it("deletes a resource only after the second phase of a placeholder whose current instance has a stale edge to it", () => {
    // `y` waits for `m`, and so for p's apply node, which keeps `p` as it is.
    const graph = graphOf(placeholderRetired.types, placeholderRetired.next, {
      y: { type: "Y", edges: [] },
      p: { type: "P", edges: ["y", "m"] },
      m: { type: "M", edges: ["p"] },
    });

    expect(cascadeOf(graph, "y")).toEqual([{ id: "p", retiredOnly: true }]);
    expect(waitsFor(graph, "replace-delete:y", "full:p")).toBe(true);
  });

  it("does not refuse the replace of a resource that joins the cycle of a placeholder with a stale edge to it, and lists the use for deploy to check", () => {
    // p's full node waits for y's apply node, so the delete of `y` cannot
    // wait for it. Whether `p` still uses `y` then depends on whether the
    // deploy replaces `p`, which is not known when the graph is built.
    const graph = graphOf(
      { Y: { blocks: [] }, P: { blocks: ["Y"] }, M: { blocks: [] } },
      [
        { id: "p", type: "P", deps: [n("m")] },
        { id: "y", type: "Y", deps: [n("p")] },
        { id: "m", type: "M", deps: [n("y")] },
      ],
      {
        y: { type: "Y", edges: [] },
        p: { type: "P", edges: ["y"] },
        m: { type: "M", edges: [] },
      },
    );

    expect([...graph.unorderable.keys()]).toEqual([]);
    expect(waitsFor(graph, "replace-delete:y", "apply:p")).toBe(true);
    expect(waitsFor(graph, "replace-delete:y", "full:p")).toBe(false);
    expect(waitsFor(graph, "decide:y", "apply:p")).toBe(true);
    expect([...graph.placeholderUses]).toEqual([
      ["y", [{ placeholder: "p", deleted: "y" }]],
    ]);
  });

  it("applies a dependent with a stale edge before the delete, where deleting it first would make a loop", () => {
    // A review found this state. In state, r uses y2 and y2 uses y1. In
    // code, y1 uses r. Deleting r first for y2 puts r's decide after
    // y2's, and y2's after y1's, which comes after r's apply.
    const graph = graphOf(
      { A: { blocks: ["A"] } },
      [
        { id: "r", type: "A", deps: [] },
        { id: "y1", type: "A", deps: [n("r")] },
        { id: "y2", type: "A", deps: [] },
      ],
      {
        r: { type: "A", edges: ["y2"] },
        y1: { type: "A", edges: [] },
        y2: { type: "A", edges: ["y1"] },
      },
    );

    expect(cascadeOf(graph, "y2")).toEqual([{ id: "r", retiredOnly: true }]);
    expect(waitsFor(graph, "replace-delete:y2", "apply:r")).toBe(true);
    expect(waitsFor(graph, "decide:r", "del-for:r:y2")).toBe(false);
    expect(cascadeOf(graph, "y1")).toEqual([
      { id: "r", retiredOnly: true },
      { id: "y2", retiredOnly: true },
    ]);
  });

  it("deletes a dependent with a stale edge first when applying it first would make a loop", () => {
    // In state, e uses d and d uses y. In code, e uses y. Applying d before
    // y's delete and e before d's would need y applied before y's delete.
    const types = {
      Y: { blocks: [] },
      D: { blocks: ["Y"] },
      E: { blocks: ["D"] },
    };
    const graph = graphOf(
      types,
      [
        { id: "y", type: "Y", deps: [] },
        { id: "d", type: "D", deps: [] },
        { id: "e", type: "E", deps: [n("y")] },
      ],
      {
        y: { type: "Y", edges: [] },
        d: { type: "D", edges: ["y"] },
        e: { type: "E", edges: ["d"] },
      },
    );

    // d falls back to delete before, and e stays apply before for d.
    expect(cascadeOf(graph, "y")).toEqual([
      { id: "d", retiredOnly: false },
      { id: "e", retiredOnly: false },
    ]);
    expect(cascadeOf(graph, "d")).toEqual([{ id: "e", retiredOnly: true }]);
    expect(waitsFor(graph, "replace-delete:d", "apply:e")).toBe(true);
  });

  it('switches the fewest pairs to "delete before", where switching the first pair in sorted order leaves a loop with no pair', () => {
    const { types, old, next } =
      scenarios[
        "a chain of four whose edges reverse in code, two of them replaced"
      ]!;
    const graph = graphOf(types, next, stateOf(old));

    expect([...graph.unorderable.keys()]).toEqual([]);
    // Only `[x5, x3]` is switched. `[x3, x1]`, first in sorted order, stays
    // "apply before". `x5` reaches `x1` in code, so it is deleted for x1's
    // replace in any case.
    expect(cascadeOf(graph, "x3")).toEqual([
      { id: "x5", retiredOnly: false },
      { id: "x6", retiredOnly: true },
    ]);
    expect(cascadeOf(graph, "x1")).toEqual([
      { id: "x3", retiredOnly: true },
      { id: "x5", retiredOnly: false },
      { id: "x6", retiredOnly: true },
    ]);
  });

  it('gives up the search for pairs to switch at its limit, and leaves out the cascades on the loop of the graph with every pair "apply before"', () => {
    const build = (scenario: Scenario, limit?: number) => {
      const world = defineWorld(scenario.types);
      return buildApplyGraph({
        units: orderDeployUnits(world.declare(scenario.next, {})),
        records: Object.entries(stateOf(scenario.old)).map(
          ([id, { type, edges }]) => record(id, type, edges),
        ),
        registry: world.registry as ResourceRegistry,
        fallbackSearchLimit: limit,
      });
    };
    const scenario =
      scenarios[
        "a chain of four whose edges reverse in code, two of them replaced"
      ]!;

    // The graph with every pair "apply before" has a loop, so the search
    // builds a second graph.
    expect([...build(scenario, 2).unorderable.keys()]).toEqual([]);
    const capped = build(scenario, 1).unorderable;
    expect([...capped.keys()].sort()).toEqual(["x1", "x3"]);
    expect(capped.get("x1")?.message).toContain(
      "by their records in state, they block each other's deletes in a loop, and deploy gave up after it built 1 graph without",
    );
    // A limit below one builds the first graph all the same.
    expect([...build(scenario, 0).unorderable.keys()].sort()).toEqual([
      "x1",
      "x3",
    ]);
    // Without a limit given, the search gives up after
    // `FALLBACK_SEARCH_LIMIT` graphs, on the group that it has not ordered.
    expect(FALLBACK_SEARCH_LIMIT).toBe(1000);
    expect([...build(copies(scenario, 10)).unorderable.keys()]).toEqual([]);
    expect([...build(overSearchLimit).unorderable.keys()].sort()).toEqual([
      "a0",
      "a7",
    ]);
  });

  it("says that a loop through the turns of a credential chain goes through those turns when the search for pairs to switch gives up", () => {
    // `a` and the placeholder `p` take the key of `t`. p's second turn ends
    // after a's turn starts: p's record blocks a's delete through `e`, so
    // `del-for:p:a` follows `decide:a` and comes before `full-decide:p`. And
    // a's turn ends after p's second turn: `q` moves away from `a` and uses
    // `p`, so a's delete waits for `apply:q`, which waits for `full:p`.
    const types = {
      T: { blocks: [], producer: true },
      A: { blocks: [] },
      E: { blocks: ["A"] },
      P: { blocks: ["E"] },
      M: { blocks: [] },
      Q: { blocks: ["A"] },
    };
    const key = { ...n("t"), credential: true };
    const world = defineWorld(types);
    const build = (limit?: number) =>
      buildApplyGraph({
        units: orderDeployUnits(
          world.declare(
            [
              { id: "t", type: "T", deps: [] },
              { id: "e", type: "E", deps: [] },
              { id: "p", type: "P", deps: [key, n("e"), n("m")] },
              { id: "m", type: "M", deps: [n("p")] },
              { id: "a", type: "A", deps: [key, n("m")] },
              { id: "q", type: "Q", deps: [n("p")] },
            ],
            {},
          ),
        ),
        records: [
          record("t", "T", []),
          record("a", "A", ["t"]),
          record("e", "E", ["a"]),
          record("p", "P", ["t", "e", "m"]),
          record("m", "M", ["p"]),
          record("q", "Q", ["a"]),
        ],
        registry: world.registry as ResourceRegistry,
        credentials: [{ producer: "t", consumers: ["a", "p"], rotates: true }],
        fallbackSearchLimit: limit,
      });

    const graph = build();
    expect([...graph.unorderable.keys()]).toEqual([]);
    // `q` is deleted first, which ends a's turn before p's second turn.
    expect(cascadeOf(graph, "a")).toContainEqual({
      id: "q",
      retiredOnly: false,
    });
    expect(build(1).unorderable.get("a")?.message).toContain(
      "some of them take credentials that deploy can rotate, one at a time, and these turns form a loop with the deletes that their records in state block, and deploy gave up after it built 1 graph",
    );
  });

  it("leaves out the cascade of a replace whose blocking records block each other's delete through a retired instance, and plan refuses the replace", async () => {
    // d's retired instance uses e, and e uses d. A replace of y must delete
    // both first, and neither can go first.
    const types = {
      Y: { blocks: [] },
      D: { blocks: ["Y", "E"], createFirst: true },
      E: { blocks: ["D"] },
    };
    const code: CodeResource[] = [
      { id: "y", type: "Y", deps: [] },
      { id: "d", type: "D", deps: [] },
    ];
    const state: Record<
      string,
      { type: string; edges: string[]; retired?: string[][] }
    > = {
      y: { type: "Y", edges: [] },
      d: { type: "D", edges: [], retired: [["e", "y"]] },
      e: { type: "E", edges: ["d"] },
    };
    const message =
      "Deploy cannot order the changes to d and e for a delete-first replace of y";

    const graph = graphOf(types, code, state);
    expect(cascadeOf(graph, "y")).toEqual([]);
    expect(graph.unorderable.get("y")?.message).toContain(message);
    const world = defineWorld(types);
    await expect(
      createPlan({
        resources: world.declare(code, { y: "/new/" }),
        state: new MemoryStateBackend(
          Object.fromEntries(
            Object.entries(state).map(([id, { type, edges, retired }]) => [
              id,
              record(id, type, edges, retired),
            ]),
          ),
        ),
        app: "shop",
        stage: "prod",
        registry: world.registry,
      }),
    ).rejects.toThrow(message);
  });

  describe("holds back a new dependency", () => {
    // In state, y uses x and blocks its delete. In code, y no longer uses
    // x, and x takes w, which uses y.
    const types = { A: { blocks: [] }, B: { blocks: ["A"] } };
    const code: CodeResource[] = [
      { id: "y", type: "B", deps: [] },
      { id: "w", type: "A", deps: [n("y")] },
      { id: "x", type: "A", deps: [n("w")] },
    ];
    const held = { id: "apply:y", kind: "sequence" };

    it("makes the resource decide after the record whose stale edge to it blocks its delete, when the dependency reaches the record", () => {
      const graph = graphOf(types, code, {
        x: { type: "A", edges: [] },
        y: { type: "B", edges: ["x"] },
        w: { type: "A", edges: [] },
      });

      expect(afterOf(graph, "decide:x")).toContainEqual(held);
    });

    it("makes the resource decide after a record whose stale edge blocks its delete through another record", () => {
      const graph = graphOf(
        { ...types, C: { blocks: ["A"] }, D: { blocks: ["C"] } },
        [
          { id: "y", type: "D", deps: [] },
          { id: "z", type: "C", deps: [n("x")] },
          { id: "w", type: "A", deps: [n("y")] },
          { id: "x", type: "A", deps: [n("w")] },
        ],
        {
          x: { type: "A", edges: [] },
          z: { type: "C", edges: ["x"] },
          y: { type: "D", edges: ["z"] },
          w: { type: "A", edges: [] },
        },
      );

      expect(afterOf(graph, "decide:x")).toContainEqual(held);
    });

    it("holds back none when the dependency does not reach the record", () => {
      const graph = graphOf(
        types,
        code.map((resource) =>
          resource.id === "w" ? { ...resource, deps: [] } : resource,
        ),
        {
          x: { type: "A", edges: [] },
          y: { type: "B", edges: ["x"] },
          w: { type: "A", edges: [] },
        },
      );

      expect(afterOf(graph, "decide:x")).not.toContainEqual(held);
    });

    it("holds back none when only the record's retired instance uses the resource, which the record's apply does not change", () => {
      const graph = graphOf(types, code, {
        x: { type: "A", edges: [] },
        y: { type: "B", edges: [], retired: [["x"]] },
        w: { type: "A", edges: [] },
      });

      expect(afterOf(graph, "decide:x")).not.toContainEqual(held);
    });

    it("holds back a dependency that only the resource's retired instance has, as its current instance takes it", () => {
      const graph = graphOf(types, code, {
        x: { type: "A", edges: [], retired: [["w"]] },
        y: { type: "B", edges: ["x"] },
        w: { type: "A", edges: [] },
      });

      expect(afterOf(graph, "decide:x")).toContainEqual(held);
    });

    it.each([
      { outcome: "added", edges: [], pending: ["w"] },
      { outcome: "removed", edges: ["w"], pending: [] },
    ])(
      "holds back a dependency that an update may have $outcome, as it is not known whether the current instance has it",
      ({ edges, pending }) => {
        const graph = graphOf(types, code, {
          x: { type: "A", edges, pending },
          y: { type: "B", edges: ["x"] },
          w: { type: "A", edges: [] },
        });

        expect(afterOf(graph, "decide:x")).toContainEqual(held);
      },
    );

    it("holds back a dependency because of an edge that an update of the other record may have added", () => {
      const graph = graphOf(types, code, {
        x: { type: "A", edges: [] },
        y: { type: "B", edges: [], pending: ["x"] },
        w: { type: "A", edges: [] },
      });

      expect(afterOf(graph, "decide:x")).toContainEqual(held);
    });
  });

  it("deletes each record of a chain after the records that block it", () => {
    const code: CodeResource[] = [
      { id: "a", type: "A", deps: [] },
      { id: "b", type: "B", deps: [n("a")] },
      { id: "c", type: "C", deps: [n("b")] },
    ];
    const graph = graphOf(
      { A: { blocks: [] }, B: { blocks: ["A"] }, C: { blocks: ["B"] } },
      code,
      stateOf(code),
    );

    expect(cascadeOf(graph, "a")).toEqual([
      { id: "b", retiredOnly: false },
      { id: "c", retiredOnly: false },
    ]);
    expect(afterOf(graph, "del-for:b:a")).toEqual(
      expect.arrayContaining([{ id: "del-for:c:a", kind: "sequence" }]),
    );
    expect(position(graph, "del-for:c:a")).toBeLessThan(
      position(graph, "del-for:b:a"),
    );
  });

  const ids = (graph: ReturnType<typeof graphOf>, kind: string) =>
    graph.nodes.filter((node) => node.kind === kind).map((node) => node.id);
  const bucketConsumers = (rotates = true): CredentialConsumers[] => [
    {
      producer: "bucket",
      consumers: ["public", "rule", "domain"],
      rotates,
    },
  ];

  it("chains the consumers of a producer in a topological order, from the last node of one to the decide of the next", () => {
    const graph = graphOf(real, bucketCode, {}, bucketConsumers());

    // Each turn also starts after the refresh nodes of the turn before.
    expect(afterOf(graph, "decide:rule")).toEqual([
      { id: "apply:bucket", kind: "dependency" },
      { id: "apply:domain", kind: "ordering" },
      { id: "refresh:domain:domain", kind: "ordering" },
    ]);
    expect(afterOf(graph, "decide:public")).toEqual([
      { id: "apply:bucket", kind: "dependency" },
      { id: "apply:rule", kind: "ordering" },
      { id: "refresh:domain:rule", kind: "ordering" },
      { id: "refresh:rule:rule", kind: "ordering" },
    ]);
  });

  it("gives the producer an obtain node for each consumer, after its decide and before it acts, after every earlier consumer", () => {
    const graph = graphOf(real, bucketCode, {}, bucketConsumers());

    expect(ids(graph, "obtain")).toEqual([
      "obtain:bucket:domain",
      "obtain:bucket:rule",
      "obtain:bucket:public",
    ]);
    expect(graph.nodes.find(({ id }) => id === "obtain:bucket:rule")).toEqual(
      expect.objectContaining({ resourceId: "bucket", consumer: "rule" }),
    );
    expect(afterOf(graph, "obtain:bucket:public")).toEqual([
      { id: "decide:public", kind: "sequence" },
      { id: "apply:domain", kind: "ordering" },
      { id: "apply:rule", kind: "ordering" },
      // The refreshes after the turn before, which send the versions that
      // this node could rotate.
      { id: "refresh:domain:rule", kind: "ordering" },
      { id: "refresh:rule:rule", kind: "ordering" },
      // The nodes that write the bucket's record, one at a time.
      { id: "obtain:bucket:rule", kind: "ordering" },
    ]);
    expect(afterOf(graph, "replace-delete:rule")).toContainEqual({
      id: "obtain:bucket:rule",
      kind: "sequence",
    });
    expect(afterOf(graph, "apply:rule")).toContainEqual({
      id: "obtain:bucket:rule",
      kind: "sequence",
    });
  });

  it("refreshes each consumer after its own obtain node and after each later one", () => {
    const graph = graphOf(real, bucketCode, {}, bucketConsumers());

    expect(ids(graph, "refresh").sort()).toEqual([
      "refresh:domain:domain",
      "refresh:domain:public",
      "refresh:domain:rule",
      "refresh:public:public",
      "refresh:rule:public",
      "refresh:rule:rule",
    ]);
    expect(afterOf(graph, "refresh:domain:rule")).toEqual([
      { id: "apply:domain", kind: "sequence" },
      { id: "obtain:bucket:rule", kind: "sequence" },
      // The refreshes of the same consumer, one at a time.
      { id: "refresh:domain:domain", kind: "ordering" },
    ]);
    // Only the refresh after the consumer's own obtain node checks its
    // record when nothing was rotated.
    expect(
      graph.nodes
        .filter((node) => node.kind === "refresh" && node.taken)
        .map((node) => node.id)
        .sort(),
    ).toEqual([
      "refresh:domain:domain",
      "refresh:public:public",
      "refresh:rule:rule",
    ]);
  });

  it("refreshes no consumer of a producer that cannot rotate", () => {
    const graph = graphOf(real, bucketCode, {}, bucketConsumers(false));

    expect(ids(graph, "obtain")).toHaveLength(3);
    expect(ids(graph, "refresh")).toEqual([]);
  });

  it("lets the consumers of a source take their turns at once, and loads its key one consumer at a time", async () => {
    // `b` depends on `a` in code, and `c` on neither. A source never
    // rotates, so no turn waits for an earlier one.
    const types = {
      S: { blocks: [], producer: true, source: true },
      T: { blocks: [] },
    };
    const takes = (id: string) => ({ ...n(id), credential: true });
    const code: CodeResource[] = [
      { id: "s", type: "S", deps: [] },
      { id: "a", type: "T", deps: [takes("s")] },
      { id: "b", type: "T", deps: [takes("s"), n("a")] },
      { id: "c", type: "T", deps: [takes("s")] },
    ];
    const graph = graphOf(types, code, {}, [
      { producer: "s", consumers: ["a", "b", "c"], rotates: false },
    ]);

    expect(graph.unorderable.size).toBe(0);
    expect(afterOf(graph, "decide:b")).toEqual([
      { id: "apply:s", kind: "dependency" },
      { id: "apply:a", kind: "dependency" },
    ]);
    expect(afterOf(graph, "decide:c")).toEqual([
      { id: "apply:s", kind: "dependency" },
    ]);
    expect(waitsFor(graph, "apply:c", "apply:a")).toBe(false);
    expect(waitsFor(graph, "apply:a", "apply:c")).toBe(false);
    // The obtain nodes write the source's record, one at a time.
    expect(afterOf(graph, "obtain:s:c")).toEqual([
      { id: "decide:c", kind: "sequence" },
      { id: "obtain:s:a", kind: "ordering" },
    ]);
    expect(afterOf(graph, "obtain:s:b")).toEqual([
      { id: "decide:b", kind: "sequence" },
      { id: "obtain:s:c", kind: "ordering" },
    ]);

    // A deploy in a new process, which holds no key, replaces each
    // consumer, so that each create receives the key.
    const world = defineWorld(types);
    const runtime = createRuntime({ registry: world.registry });
    try {
      await runtime.deploy("old", world.declare(code, {}));
      world.calls.length = 0;
      const paths = { a: "/new/", b: "/new/", c: "/new/" };
      await runtime.nextProcess("next", world.declare(code, paths));

      expect(world.mismatches(code, paths)).toEqual([]);
      expect(world.calls.filter((call) => call.startsWith("load "))).toEqual([
        "load s",
      ]);
    } finally {
      runtime.close();
    }
  });

  it("chains the consumers of producers that share a consumer in one chain, and refreshes an earlier consumer once per turn, after every obtain node of the turn", () => {
    // `c` takes the credentials of `p1` and `p2`, `d` those of `p1` and
    // `p2`, and `e` only that of `p2`.
    const types = { P: { blocks: [] }, C: { blocks: [] } };
    const code: CodeResource[] = [
      { id: "p1", type: "P", deps: [] },
      { id: "p2", type: "P", deps: [] },
      { id: "p3", type: "P", deps: [] },
      { id: "c", type: "C", deps: [n("p1"), n("p2")] },
      { id: "d", type: "C", deps: [n("p1"), n("p2"), n("c")] },
      { id: "e", type: "C", deps: [n("p2"), n("d")] },
      { id: "f", type: "C", deps: [n("p3")] },
    ];
    const graph = graphOf(types, code, {}, [
      { producer: "p1", consumers: ["c", "d"], rotates: true },
      { producer: "p2", consumers: ["c", "d", "e"], rotates: true },
      { producer: "p3", consumers: ["f"], rotates: true },
    ]);

    expect(ids(graph, "obtain").sort()).toEqual([
      "obtain:p1:c",
      "obtain:p1:d",
      "obtain:p2:c",
      "obtain:p2:d",
      "obtain:p2:e",
      "obtain:p3:f",
    ]);
    expect(ids(graph, "refresh").sort()).toEqual([
      "refresh:c:c",
      "refresh:c:d",
      "refresh:c:e",
      "refresh:d:d",
      "refresh:d:e",
      "refresh:e:e",
      "refresh:f:f",
    ]);
    expect(afterOf(graph, "refresh:c:d")).toEqual([
      { id: "apply:c", kind: "sequence" },
      { id: "obtain:p1:d", kind: "sequence" },
      { id: "obtain:p2:d", kind: "sequence" },
      { id: "refresh:c:c", kind: "ordering" },
    ]);
    // The next turn rotates only after the refreshes of the turn before.
    expect(afterOf(graph, "obtain:p2:e")).toContainEqual({
      id: "refresh:c:d",
      kind: "ordering",
    });
    // `f` shares no consumer with the others, so its turn is in a chain of
    // its own.
    expect(waitsFor(graph, "decide:f", "apply:c")).toBe(false);
  });

  describe("batches", () => {
    const types = { P: { blocks: [] }, C: { blocks: [] } };
    const producer = (id: string): CodeResource => ({
      id,
      type: "P",
      deps: [],
    });
    const consumer = (id: string, ...deps: string[]): CodeResource => ({
      id,
      type: "C",
      deps: deps.map(n),
    });

    it("obtains once for consumers that can take their turns at once, after each has decided and applied what needs no new value", () => {
      const code = [
        producer("p"),
        consumer("a", "p"),
        consumer("b", "p"),
        consumer("c", "p", "b"),
      ];
      const graph = graphOf(types, code, {}, [
        {
          producer: "p",
          consumers: ["a", "b", "c"],
          rotates: true,
          single: true,
        },
      ]);

      // `c` depends on `b`, so it decides after `b` is applied.
      expect(ids(graph, "obtain")).toEqual(["obtain:p:a", "obtain:p:c"]);
      expect(ids(graph, "early").sort()).toEqual(["early:a", "early:b"]);
      expect(afterOf(graph, "obtain:p:a")).toEqual([
        { id: "decide:a", kind: "ordering" },
        { id: "decide:b", kind: "ordering" },
        { id: "early:a", kind: "ordering" },
        { id: "early:b", kind: "ordering" },
      ]);
      expect(afterOf(graph, "apply:b")).toEqual([
        { id: "decide:b", kind: "sequence" },
        { id: "replace-delete:b", kind: "sequence" },
        { id: "early:b", kind: "sequence" },
        { id: "obtain:p:a", kind: "sequence" },
      ]);
      expect(afterOf(graph, "decide:c")).toEqual([
        { id: "apply:p", kind: "dependency" },
        { id: "apply:b", kind: "dependency" },
        { id: "apply:a", kind: "ordering" },
        { id: "refresh:a:a", kind: "ordering" },
        { id: "refresh:b:a", kind: "ordering" },
      ]);
      expect(ids(graph, "refresh").sort()).toEqual([
        "refresh:a:a",
        "refresh:a:c",
        "refresh:b:a",
        "refresh:b:c",
        "refresh:c:c",
      ]);
      // The next rotation waits for the refreshes after the batch.
      for (const id of ["refresh:a:a", "refresh:b:a"]) {
        expect(waitsFor(graph, "obtain:p:c", id)).toBe(true);
      }
    });

    it.each([
      {
        name: "of a producer with several credentials",
        credentials: [
          { producer: "p", consumers: ["a", "b"], rotates: true },
          { producer: "q", consumers: [], rotates: true, single: true },
        ],
      },
      {
        name: "that take the credentials of two producers",
        credentials: ["p", "q"].map((producer) => ({
          producer,
          consumers: ["a", "b"],
          rotates: true,
          single: true,
        })),
      },
    ])("chains consumers $name", ({ credentials }) => {
      const code = [
        producer("p"),
        producer("q"),
        consumer("a", "p", "q"),
        consumer("b", "p", "q"),
      ];
      const graph = graphOf(types, code, {}, credentials);

      expect(ids(graph, "early")).toEqual([]);
      expect(waitsFor(graph, "decide:b", "apply:a")).toBe(true);
    });

    it("rotates each producer of a batch only after the turns that take its credential", () => {
      // `c` takes both credentials, which puts the producers in one chain.
      const code = [
        producer("p"),
        producer("q"),
        consumer("a", "p"),
        consumer("b", "q"),
        consumer("c", "p", "q", "a", "b"),
      ];
      const graph = graphOf(types, code, {}, [
        { producer: "p", consumers: ["a", "c"], rotates: true, single: true },
        { producer: "q", consumers: ["b", "c"], rotates: true, single: true },
      ]);

      expect(ids(graph, "early").sort()).toEqual(["early:a", "early:b"]);
      // Each `obtain` node is named after the first consumer of the batch
      // that takes its producer's credential.
      expect(ids(graph, "obtain")).toEqual(
        expect.arrayContaining(["obtain:p:a", "obtain:q:b"]),
      );
      expect(waitsFor(graph, "obtain:p:a", "early:b")).toBe(false);
      expect(waitsFor(graph, "obtain:q:b", "early:a")).toBe(false);
      expect(waitsFor(graph, "apply:a", "obtain:q:b")).toBe(false);
      expect(waitsFor(graph, "decide:c", "apply:a")).toBe(true);
    });

    // `a` and `b` share a batch, and `a` also takes the key of a source.
    const withSource = {
      types: {
        P: { blocks: [], producer: true },
        S: { blocks: [], producer: true, source: true },
        C: { blocks: [] },
      },
      code: (source: boolean): CodeResource[] => {
        const takes = (id: string) => ({ ...n(id), credential: true });
        return [
          { id: "p", type: "P", deps: [] },
          { id: "s", type: "S", deps: [] },
          {
            id: "a",
            type: "C",
            deps: [takes("p"), ...(source ? [takes("s")] : [])],
          },
          { id: "b", type: "C", deps: [takes("p")] },
        ];
      },
    };

    it("loads a source's key before the update of a batch that receives it", async () => {
      const { types, code } = withSource;
      const world = defineWorld(types);
      const runtime = createRuntime({ registry: world.registry });
      try {
        await runtime.deploy("old", world.declare(code(false), {}));
        world.calls.length = 0;
        const paths = { b: "/new/" };
        await runtime.nextProcess("next", world.declare(code(true), paths));

        expect(world.mismatches(code(true), paths)).toEqual([]);
        // `b` needs a new value, so `a` is updated before the rotation and
        // refreshed after it.
        expect(world.calls.slice(0, 3)).toEqual([
          "load s",
          "update a",
          "rotate p",
        ]);
        expect(world.calls.filter((call) => call === "update a")).toHaveLength(
          2,
        );
      } finally {
        runtime.close();
      }
    });

    it("rotates nothing when an update of the batch fails, so that no consumer is left with a revoked value", async () => {
      const { types, code } = withSource;
      const world = defineWorld(types);
      const runtime = createRuntime({ registry: world.registry });
      try {
        await runtime.deploy("old", world.declare(code(false), {}));
        world.calls.length = 0;
        world.failing.add("update a");
        const paths = { b: "/new/" };
        const next = () => world.declare(code(true), paths);
        await expect(runtime.nextProcess("next", next())).rejects.toThrow(
          "update a failed",
        );

        expect(world.calls).toEqual(["load s"]);
        expect(world.revokedHeld(code(true), new Set())).toEqual([]);

        await runtime.abandon("next");
        await runtime.nextProcess("again", next());
        expect(world.mismatches(code(true), paths)).toEqual([]);
      } finally {
        runtime.close();
      }
    });
  });

  it("deletes the records that block a consumer's delete only after its obtain node", () => {
    const graph = graphOf(real, apiCode, stateOf(apiCode), [
      { producer: "fn", consumers: ["int1", "int2"], rotates: true },
    ]);

    expect(afterOf(graph, "del-for:r1:int1")).toContainEqual({
      id: "obtain:fn:int1",
      kind: "sequence",
    });
  });

  it("orders a producer's consumers so that the chain makes no loop where an order without one exists", () => {
    // In state, c2 uses c1. In code, c2 moves away from c1, so it is applied
    // before c1's delete. If c1 went first, c2's decide would come after
    // c1's apply, which waits for c2's apply.
    const types = { P: { blocks: [] }, C: { blocks: ["C"] } };
    const code: CodeResource[] = [
      { id: "p", type: "P", deps: [] },
      { id: "c1", type: "C", deps: [n("p")] },
      { id: "c2", type: "C", deps: [n("p")] },
    ];
    const state = {
      p: { type: "P", edges: [] },
      c1: { type: "C", edges: ["p"] },
      c2: { type: "C", edges: ["p", "c1"] },
    };
    const graph = graphOf(types, code, state, [
      { producer: "p", consumers: ["c1", "c2"], rotates: true },
    ]);

    expect(cascadeOf(graph, "c1")).toEqual(
      cascadeOf(graphOf(types, code, state), "c1"),
    );
    expect(cascadeOf(graph, "c1")).toEqual([{ id: "c2", retiredOnly: true }]);
    expect(waitsFor(graph, "decide:c1", "apply:c2")).toBe(true);
  });

  it("applies before a delete a record that reaches the replaced resource in state only through another record, so that a producer's chain nests no turn", () => {
    const { types, old, next } = nestedTurns;
    const graph = graphOf(types, next, stateOf(old), [
      { producer: "p", consumers: ["y", "d"], rotates: true },
    ]);

    // `d` uses `y` only through `e`, and moves away from both.
    expect(cascadeOf(graph, "y")).toEqual([
      { id: "d", retiredOnly: true },
      { id: "e", retiredOnly: true },
    ]);
    expect(cascadeOf(graph, "e")).toEqual([{ id: "d", retiredOnly: true }]);
    expect(cascadeOf(graphOf(types, next, stateOf(old)), "y")).toEqual(
      cascadeOf(graph, "y"),
    );
    expect(waitsFor(graph, "replace-delete:y", "apply:d")).toBe(true);
  });

  it("applies before a delete a record that reaches the replaced resource through another one, where nested turns once hid a pair behind a chain of record writers", () => {
    const { types, old, next } = chainHidesPair;
    const graph = graphOf(types, next, stateOf(old), [
      { producer: "x1", consumers: ["x2"], rotates: true },
      { producer: "x2", consumers: ["x3", "x4"], rotates: true },
    ]);

    expect([...graph.unorderable.keys()]).toEqual([]);
    expect(cascadeOf(graph, "x0")).toEqual([{ id: "x1", retiredOnly: true }]);
    expect(cascadeOf(graph, "x3")).toEqual([
      { id: "x4", retiredOnly: true },
      { id: "x5", retiredOnly: true },
    ]);
  });

  describe("in a cycle", () => {
    const types = {
      X: { blocks: [] },
      P: { blocks: [] },
      M: { blocks: [] },
    };

    it("gives a placeholder a turn for each phase, and chains a later member after its first phase", () => {
      const code: CodeResource[] = [
        { id: "x", type: "X", deps: [] },
        { id: "p", type: "P", deps: [n("m"), n("x")] },
        { id: "m", type: "M", deps: [n("p"), n("x")] },
      ];
      const graph = graphOf(types, code, {}, [
        { producer: "x", consumers: ["p", "m"], rotates: true },
      ]);

      expect(afterOf(graph, "obtain:x:m")).toEqual([
        { id: "decide:m", kind: "sequence" },
        { id: "apply:p", kind: "ordering" },
        { id: "obtain:x:p", kind: "ordering" },
      ]);
      // The second phase of `p` decides, then `x` obtains for that decision,
      // then `p` is updated.
      expect(afterOf(graph, "full-decide:p")).toContainEqual({
        id: "apply:m",
        kind: "dependency",
      });
      expect(afterOf(graph, "obtain:x:p:full")).toEqual([
        { id: "full-decide:p", kind: "sequence" },
        { id: "apply:p", kind: "ordering" },
        { id: "apply:m", kind: "ordering" },
        { id: "refresh:m:m", kind: "ordering" },
        { id: "obtain:x:m", kind: "ordering" },
      ]);
      expect(afterOf(graph, "full:p")).toEqual([
        { id: "full-decide:p", kind: "sequence" },
        { id: "obtain:x:p:full", kind: "sequence" },
      ]);
      // The full node of `p` takes the version that `obtain:x:m` produced, so
      // `p` is refreshed only after its own last turn, and `m` after it too.
      expect(ids(graph, "refresh").sort()).toEqual([
        "refresh:m:m",
        "refresh:m:p:full",
        "refresh:p:p:full",
      ]);
      expect(graph.nodes.find(({ id }) => id === "refresh:p:p:full")).toEqual(
        expect.objectContaining({
          taken: true,
          after: [
            { id: "full:p", kind: "sequence" },
            { id: "obtain:x:p:full", kind: "sequence" },
          ],
        }),
      );
    });

    it("gives a placeholder that takes the credential of a member of its cycle only through a contribution an obtain node for its second phase only", () => {
      const code: CodeResource[] = [
        { id: "p", type: "P", deps: [n("m")] },
        { id: "m", type: "M", deps: [n("p")] },
        { id: "c", type: "X", deps: [n("m")] },
      ];
      const graph = graphOf(types, code, {}, [
        { producer: "m", consumers: ["p", "c"], rotates: true },
      ]);

      expect(ids(graph, "obtain")).toEqual(["obtain:m:p:full", "obtain:m:c"]);
      expect(afterOf(graph, "decide:c")).toContainEqual({
        id: "full:p",
        kind: "ordering",
      });
      expect(ids(graph, "refresh").sort()).toEqual([
        "refresh:c:c",
        "refresh:p:c",
        "refresh:p:p:full",
      ]);
    });

    // `p1` and `p2` both take a contribution from `m`, so both are
    // placeholders.
    const twoPlaceholders: CodeResource[] = [
      { id: "p1", type: "P", deps: [n("m")] },
      { id: "p2", type: "P", deps: [n("m")] },
      { id: "m", type: "M", deps: [n("p1"), n("p2")] },
    ];

    it.each([
      { name: "the first takes the second's", takes: [["p2", "p1"]] },
      { name: "the second takes the first's", takes: [["p1", "p2"]] },
      {
        name: "each takes the other's",
        takes: [
          ["p1", "p2"],
          ["p2", "p1"],
        ],
      },
    ])(
      "runs the second phases of two placeholders one after the other when $name credential",
      ({ takes }) => {
        const graph = graphOf(
          types,
          twoPlaceholders,
          {},
          takes.map(([producer, consumer]) => ({
            producer: producer!,
            consumers: [consumer!],
            rotates: true,
          })),
        );

        expect(afterOf(graph, "full-decide:p2")).toContainEqual({
          id: "full:p1",
          kind: "ordering",
        });
        for (const [producer, consumer] of takes) {
          const obtain = `obtain:${producer}:${consumer}:full`;
          // The obtain node writes the producer's record, which the full
          // nodes of the producer read and write, so it runs before or
          // after them.
          expect(
            waitsFor(graph, `full-decide:${producer}`, obtain) ||
              waitsFor(graph, obtain, `full:${producer}`),
          ).toBe(true);
        }
      },
    );
  });

  it("gives each node a unique ID", () => {
    expect(applyNodeId("del-for", "a:b", { replaced: "c" })).toBe(
      "del-for:a%3Ab:c",
    );
    const graph = graphOf(real, apiCode, stateOf(apiCode));
    const ids = graph.nodes.map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

it.each(["remove", "replace"])(
  "recreates a resource edited after a stopped %s",
  async (action) => {
    const world = defineWorld(
      { table: { blocks: [] } },
      {
        before() {},
        after(op) {
          if (op === "delete") throw runtime.crash();
        },
      },
    );
    const runtime = createRuntime({ registry: world.registry });
    const table = (value: string, path = "/") =>
      world.declare([{ id: "a", type: "table", value, deps: [] }], { a: path });
    try {
      await runtime.deploy("first", table("1"));
      await expect(
        runtime.deploy("stop", action === "remove" ? [] : table("1", "/other")),
      ).rejects.toThrow("simulated process crash");
      await runtime.abandon("stop");
      expect(world.live.size).toBe(0);
      expect((await runtime.state.get("a"))?.pendingDelete).toBe(true);
      await runtime.nextProcess("edit", table("2"));
      expect(world.live.get("a")?.value).toBe("2");
    } finally {
      runtime.close();
    }
  },
);

it.each(["missing", "present"])(
  "keeps a failed delete when the next read is stale (%s)",
  async (stale) => {
    let deleting = false;
    const world = defineWorld(real, {
      before(op, id) {
        if (id !== "child") return;
        if (op === "delete") {
          deleting = true;
          if (stale === "missing") {
            throw new ResourceDeletionRefusedError("delete failed");
          }
          throw new Error("delete failed");
        }
        if (deleting && op === "read" && stale === "missing") {
          throw new ResourceNotFoundError(id);
        }
      },
      after() {},
    });
    const runtime = createRuntime({ registry: world.registry });
    const app = () =>
      world.declare(
        [
          { id: "parent", type: "Bucket", deps: [] },
          { id: "child", type: "Bucket", deps: [n("parent")] },
        ],
        {},
      );
    try {
      await runtime.deploy("old", app());
      await expect(runtime.destroy("remove", app())).rejects.toThrow(
        "delete failed",
      );
      expect(world.live.has("parent")).toBe(true);
      expect((await runtime.state.get("child"))?.pendingDelete).toBe(true);
      if (stale === "present") {
        // The provider finishes the timed-out delete after destroy returns.
        expect(world.live.delete("child")).toBe(true);
        await runtime.nextProcess("restore", app());
        expect(world.live.has("child")).toBe(true);
      }
    } finally {
      runtime.close();
    }
  },
);
