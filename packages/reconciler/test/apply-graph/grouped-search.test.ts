/**
 * The search for pairs to switch to "delete before" (see "Apply Graph" in
 * `docs/internals/durable-execution.md`). Each group of connected loops is
 * searched by itself, and all groups share one budget of graphs, so that a
 * loop that no switch removes, or a group that needs many graphs, does not
 * make deploy refuse the replaces on other loops.
 */
import type { StateNode } from "@notation/state";
import { describe, expect, it } from "vitest";
import {
  buildApplyGraph,
  constructApplyGraph,
  FALLBACK_SEARCH_LIMIT,
  type ApplyGraph,
} from "../../src/apply-graph";
import { credentialConsumers } from "../../src/credentials";
import { assertCycleDeletesOrdered, orderDeployUnits } from "../../src/cycles";
import type { Plan } from "../../src/plan";
import { createPlan } from "../../src/planner";
import type { ResourceRegistry } from "../../src/resource-registry";
import {
  defineWorld,
  k,
  n,
  type CodeResource,
  type Scenario,
  type TypeInfo,
} from "../helpers/fake-cloud";
import { createRuntime } from "../helpers/in-memory-runtime";
import {
  GRAPH_COUNT,
  SEED,
  TIMEOUT,
  named,
  randomScenario,
  recordsOf,
  report,
  rng,
} from "../helpers/random-scenarios";

// The scenario `a chain of four whose edges reverse in code, two of them
// replaced` of `apply-graph.test.ts`. Its first graph has a loop, and the
// search switches `[x5, x3]` in its second graph.
const chainOfFour: Scenario = {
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
};

// A chain of nine records of a type that blocks its own type, where only
// the last uses the first in code. Its loops are connected, and the search
// needs more graphs than `FALLBACK_SEARCH_LIMIT` to remove them.
const chainOfNine: Scenario = (() => {
  const ids = Array.from({ length: 9 }, (_, i) => `a${i}`);
  return {
    types: { A: { blocks: ["A"] } },
    old: ids.map((id, i) => ({
      id,
      type: "A",
      deps: i === 0 ? [] : [n(ids[i - 1]!)],
    })),
    next: ids.map((id) => ({
      id,
      type: "A",
      deps: id === "a8" ? [n("a0")] : [],
    })),
    forced: ["a0"],
  };
})();

/** `count` copies of a scenario, with the IDs of copy i prefixed `c<i>`. */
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

function join(...scenarios: Scenario[]): Scenario {
  return {
    types: Object.assign({}, ...scenarios.map(({ types }) => types)),
    old: scenarios.flatMap(({ old }) => old),
    next: scenarios.flatMap(({ next }) => next),
    forced: scenarios.flatMap(({ forced }) => forced),
  };
}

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

const recordsOfCode = (code: CodeResource[]) =>
  code.map(({ id, type, deps }) =>
    record(
      id,
      type,
      deps.map((dep) => dep.id),
    ),
  );

// `d` keeps a retired instance that uses `e`, and `e` uses `d`, so the
// cascade of `y` has a loop that no switch removes (see the first state of
// the table in "Apply Graph").
const impossibleTypes: Record<string, TypeInfo> = {
  Y: { blocks: [] },
  D: { blocks: ["Y", "E"], createFirst: true },
  E: { blocks: ["D"] },
};
const impossibleCode: CodeResource[] = [
  { id: "y", type: "Y", deps: [] },
  { id: "d", type: "D", deps: [] },
];
const impossibleRecords = [
  record("y", "Y", []),
  record("d", "D", [], [["e", "y"]]),
  record("e", "E", ["d"]),
];

function build(
  types: Record<string, TypeInfo>,
  code: CodeResource[],
  records: StateNode[],
  limit?: number,
) {
  const world = defineWorld(types);
  const resources = world.declare(code, {});
  const stats = { graphs: 0, merges: 0 };
  const graph = buildApplyGraph({
    units: orderDeployUnits(resources),
    records,
    registry: world.registry as ResourceRegistry,
    credentials: credentialConsumers(resources),
    fallbackSearchLimit: limit,
    stats,
  });
  return { graph, stats };
}

/** The records that the `del-for` nodes for `replaced` delete, by ID. */
const cascadeOf = (graph: ApplyGraph, replaced: string) =>
  graph.nodes
    .filter((node) => node.kind === "del-for" && node.replaced === replaced)
    .map(({ resourceId, retiredOnly }) => ({
      id: resourceId,
      retiredOnly: Boolean(retiredOnly),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

/** The cascade of `x3` in the chain of four, once its pair is switched. */
const switchedCascade = (prefix: string) => [
  { id: `${prefix}x5`, retiredOnly: false },
  { id: `${prefix}x6`, retiredOnly: true },
];

describe("the search for pairs to switch", () => {
  it.each([9, 10, 20])(
    "orders %i independent swaps, each with the graphs that it needs alone",
    (count) => {
      const { types, old, next } = copies(chainOfFour, count);
      const { graph, stats } = build(types, next, recordsOfCode(old));

      expect([...graph.unorderable.keys()]).toEqual([]);
      for (let index = 0; index < count; index++) {
        expect(cascadeOf(graph, `c${index}x3`)).toEqual(
          switchedCascade(`c${index}`),
        );
      }
      // The first graph, two for each copy, and the graph with every
      // switch. A joint search of the copies needs 2^count graphs.
      expect(stats.graphs).toBe(2 * count + 2);
    },
  );

  it("orders each swap beside a loop that no switch removes, and leaves out only that loop's cascade", () => {
    const swaps = copies(chainOfFour, 9);
    const { graph } = build(
      { ...swaps.types, ...impossibleTypes },
      [...swaps.next, ...impossibleCode],
      [...recordsOfCode(swaps.old), ...impossibleRecords],
    );

    expect([...graph.unorderable.keys()]).toEqual(["y"]);
    expect(graph.unorderable.get("y")!.message).toContain(
      "Deploy cannot order the changes to d and e for a delete-first replace of y: by their records in state, which include their retired instances, they block each other's deletes in a loop.",
    );
    for (let index = 0; index < 9; index++) {
      expect(cascadeOf(graph, `c${index}x3`)).toEqual(
        switchedCascade(`c${index}`),
      );
    }
  });

  it("gives up on a group that needs more graphs than the budget, says so, and orders the other groups", () => {
    const alone = build(
      chainOfNine.types,
      chainOfNine.next,
      recordsOfCode(chainOfNine.old),
    );
    expect([...alone.graph.unorderable.keys()].sort()).toEqual(["a0", "a7"]);
    expect(alone.graph.unorderable.get("a0")!.message).toContain(
      `deploy gave up after it built ${FALLBACK_SEARCH_LIMIT} graphs`,
    );
    expect(alone.stats.graphs).toBeLessThanOrEqual(FALLBACK_SEARCH_LIMIT + 2);

    // The swaps are searched in turn with the chain of nine, so each gets
    // its two graphs before the budget runs out.
    const scenario = join(chainOfNine, copies(chainOfFour, 9));
    const { graph, stats } = build(
      scenario.types,
      scenario.next,
      recordsOfCode(scenario.old),
    );
    expect([...graph.unorderable.keys()].sort()).toEqual(["a0", "a7"]);
    for (let index = 0; index < 9; index++) {
      expect(cascadeOf(graph, `c${index}x3`)).toEqual(
        switchedCascade(`c${index}`),
      );
    }
    // One budget for all groups: the graphs of the whole search, and the
    // graphs that compose and check the groups' switches.
    expect(stats.graphs).toBeLessThanOrEqual(FALLBACK_SEARCH_LIMIT + 2);
  });

  it("shares a low budget fairly, so that small groups are ordered first", () => {
    const scenario = join(chainOfNine, copies(chainOfFour, 3));
    const records = recordsOfCode(scenario.old);
    // The first graph and one round of the four groups.
    const low = build(scenario.types, scenario.next, records, 5);
    expect([...low.graph.unorderable.keys()].sort()).toEqual(
      ["a0", "a7", "c0x1", "c0x3", "c1x1", "c1x3", "c2x1", "c2x3"].sort(),
    );
    expect(low.graph.unorderable.get("c0x3")!.message).toContain(
      "deploy gave up after it built 5 graphs",
    );
    // A second round removes the loops of the swaps.
    const enough = build(scenario.types, scenario.next, records, 9);
    expect([...enough.graph.unorderable.keys()].sort()).toEqual(["a0", "a7"]);
  });

  it("builds the first graph whatever the budget, and gives up after it", () => {
    for (const limit of [0, 1]) {
      const { graph, stats } = build(
        chainOfFour.types,
        chainOfFour.next,
        recordsOfCode(chainOfFour.old),
        limit,
      );
      expect([...graph.unorderable.keys()].sort()).toEqual(["x1", "x3"]);
      expect(graph.unorderable.get("x1")!.message).toContain(
        "deploy gave up after it built 1 graph without",
      );
      // The graph without the cascades on the loop.
      expect(stats.graphs).toBe(2);
    }
  });

  it("joins the groups that a loop of the whole graph connects, and searches them again", () => {
    // From the random comparison below (seed 1000). The search gives up a
    // group without an order, and the loops of its other cascades connect
    // it with a group that is ordered, so step 2 joins them. No set of
    // pairs orders the cascade of x0, which is all that it leaves out.
    const types: Record<string, TypeInfo> = {
      T0: { blocks: ["T0", "T2", "T3"], createFirst: true },
      T1: { blocks: ["T0", "T3", "T4"], createFirst: true },
      T2: { blocks: ["T1", "T3"] },
      T3: { blocks: ["T0"] },
      T4: { blocks: [] },
    };
    const code: CodeResource[] = [
      { id: "x0", type: "T3", deps: [] },
      { id: "x2", type: "T0", deps: [n("x0")] },
      { id: "x3", type: "T0", deps: [n("x2"), k("x0")] },
      { id: "x4", type: "T3", deps: [n("x0")] },
    ];
    const records = [
      record("x0", "T3", []),
      record("x1", "T0", [], [["x4", "x3", "x0"]]),
      record("x2", "T0", ["x3"], [[]]),
      record("x3", "T0", ["x0", "x2"]),
      record("x4", "T3", ["x0", "x1"]),
    ];
    const { graph, stats } = build(types, code, records);

    expect(stats.merges).toBeGreaterThan(0);
    expect([...graph.unorderable.keys()]).toEqual(["x0"]);
    const world = defineWorld(types);
    const resources = world.declare(code, {});
    expect(
      fewestSwitches(
        {
          units: orderDeployUnits(resources),
          records,
          registry: world.registry as ResourceRegistry,
          credentials: credentialConsumers(resources),
        },
        10,
      ),
    ).toBeUndefined();
  });

  it("builds the same graph each time", () => {
    const scenario = join(chainOfNine, copies(chainOfFour, 4));
    const records = recordsOfCode(scenario.old);
    const first = build(scenario.types, scenario.next, records, 200);
    const second = build(scenario.types, scenario.next, records, 200);
    expect(JSON.stringify(second.graph.nodes)).toEqual(
      JSON.stringify(first.graph.nodes),
    );
    expect([...second.graph.unorderable.keys()]).toEqual([
      ...first.graph.unorderable.keys(),
    ]);
  });
});

/**
 * Builds the graph of each set of pairs switched to "delete before", from
 * the fewest pairs up, and returns the size of the first set whose graph
 * has no loop, or `undefined` if none has. Gives up past `max` pairs.
 */
function fewestSwitches(
  opts: Parameters<typeof constructApplyGraph>[0],
  max: number,
): number | undefined | "too many" {
  const root = constructApplyGraph(opts, new Set(), new Set());
  if (!root.loop) return 0;
  const pairs = [...new Set(root.applyBefore.values())].sort();
  if (pairs.length > max) return "too many";
  const subsets = (size: number, from = 0): string[][] =>
    size === 0
      ? [[]]
      : pairs
          .slice(from)
          .flatMap((pair, index) =>
            subsets(size - 1, from + index + 1).map((rest) => [pair, ...rest]),
          );
  for (let size = 1; size <= pairs.length; size++) {
    for (const subset of subsets(size)) {
      if (!constructApplyGraph(opts, new Set(subset), new Set()).loop) {
        return size;
      }
    }
  }
  return undefined;
}

describe("the search for pairs to switch, against every set of pairs", () => {
  // For each random state, every set of pairs, from the fewest up. Where a
  // set gives a graph without a loop, the search must find a set as small,
  // and must refuse no replace. The search tries only pairs on a loop, and
  // a switch can also remove a loop by taking a record out of a cascade,
  // so it can need more switches than the fewest, or miss a set. Each such
  // state is reported.
  it(
    "switches the fewest pairs, and refuses no replace that some set of pairs orders",
    () => {
      const r = rng(5150 + SEED);
      const counts = {
        searched: 0,
        orderable: 0,
        impossible: 0,
        more: 0,
        missed: 0,
        tooMany: 0,
        // States whose groups, once searched, were joined again.
        joined: 0,
      };
      const problems: string[] = [];
      for (let index = 0; index < GRAPH_COUNT; index++) {
        const scenario = randomScenario(r, {
          cycle: index % 2 === 0,
          mutate: 0.9,
          credentials: index % 3 === 0,
        });
        const records = recordsOf(scenario, r, index % 4 === 0);
        const world = defineWorld(scenario.types);
        const resources = world.declare(scenario.next, {});
        let units;
        try {
          units = orderDeployUnits(resources);
          for (const unit of units) assertCycleDeletesOrdered(unit);
        } catch {
          continue;
        }
        const opts = {
          units,
          records,
          registry: world.registry as ResourceRegistry,
          credentials: credentialConsumers(resources),
        };
        if (!constructApplyGraph(opts, new Set(), new Set()).loop) continue;
        counts.searched++;
        const fewest = fewestSwitches(opts, 10);
        if (fewest === "too many") {
          counts.tooMany++;
          continue;
        }
        let graph: ApplyGraph;
        const stats = { graphs: 0, merges: 0, switched: [] as string[] };
        try {
          graph = buildApplyGraph({ ...opts, stats });
        } catch {
          // A loop through no cascade refuses the deploy. Some set of
          // pairs must then order nothing either.
          if (fewest !== undefined)
            problems.push(`refused\n${named(scenario)}`);
          continue;
        }
        if (stats.merges > 0) counts.joined++;
        if (fewest === undefined) {
          counts.impossible++;
          continue;
        }
        counts.orderable++;
        if (graph.unorderable.size > 0) {
          counts.missed++;
          problems.push(
            `missed ${fewest} for ${[...graph.unorderable.keys()]}\n${named(scenario)}`,
          );
        } else if (stats.switched.length > fewest) {
          counts.more++;
          problems.push(
            `${stats.switched.length} switches, not ${fewest}\n${named(scenario)}`,
          );
        }
      }
      report("the search against every set of pairs", counts);

      expect(counts.orderable).toBeGreaterThan(0);
      // See the comment above. A miss or an extra switch is allowed in a
      // few states in a thousand that the search reaches.
      expect(
        counts.missed + counts.more,
        problems.join("\n\n"),
      ).toBeLessThanOrEqual(3 + counts.searched / 200);
    },
    TIMEOUT,
  );
});

/**
 * The resources that a plan replaces for a known reason, or because they
 * block the delete of such a resource.
 */
function plannedReplaces(plan: Plan): string[] {
  return plan.nodes
    .filter(
      ({ decision, replaceFields = [], replacedDependency }) =>
        ["replace", "drift-replace"].includes(decision) &&
        (replaceFields.some((field) => field.known) || replacedDependency),
    )
    .map(({ id }) => id)
    .sort();
}

/** The resources that a deploy created after it deleted them. */
const deployedReplaces = (calls: string[]) =>
  [
    ...new Set(
      calls
        .filter((call) => call.startsWith("create "))
        .map((call) => call.slice("create ".length))
        .filter((id) => calls.includes(`delete ${id}`)),
    ),
  ].sort();

describe("deploys with the search for pairs to switch", () => {
  async function deploy(
    scenario: Scenario,
    failing: string[] = [],
  ): Promise<{
    world: ReturnType<typeof defineWorld>;
    runtime: ReturnType<typeof createRuntime>;
    paths: Record<string, string>;
    planned: string[];
    error: unknown;
  }> {
    const world = defineWorld(scenario.types);
    const runtime = createRuntime({ registry: world.registry });
    const paths = Object.fromEntries(
      scenario.forced.map((id) => [id, "/new/"]),
    );
    await runtime.deploy("old", world.declare(scenario.old, {}));
    world.calls.length = 0;
    const plan = await createPlan({
      resources: world.declare(scenario.next, paths),
      state: runtime.state,
      app: "shop",
      stage: "prod",
      registry: world.registry,
    });
    for (const call of failing) world.failing.add(call);
    const error = await runtime
      .deploy("next", world.declare(scenario.next, paths))
      .then(() => undefined)
      .catch((error: unknown) => error);
    return { world, runtime, paths, planned: plannedReplaces(plan), error };
  }

  it("deploys ten independent swaps in one deploy, deleting only what plan shows", async () => {
    // A joint search of these copies needs 1,024 graphs, and refused the
    // swap of the first copy.
    const scenario = copies(chainOfFour, 10);
    const { world, runtime, paths, planned, error } = await deploy(scenario);

    expect(error).toBeUndefined();
    expect(world.mismatches(scenario.next, paths)).toEqual([]);
    expect(deployedReplaces(world.calls)).toEqual(planned);
    // In each copy, x1 and x3 are replaced, and x5 is deleted and created
    // again for x3's replace.
    expect(planned).toHaveLength(30);
    world.calls.length = 0;
    await runtime.deploy("again", world.declare(scenario.next, paths));
    expect(world.calls).toEqual([]);
    runtime.close();
  });

  it("deploys every swap beside a loop that no switch removes, fails only that replace, and converges after the previous version", async () => {
    const swaps = copies(chainOfFour, 9);
    const scenario = join(
      {
        types: { ...impossibleTypes, Z: { blocks: [] } },
        old: [
          { id: "y", type: "Y", deps: [] },
          { id: "e", type: "E", deps: [] },
          { id: "d", type: "D", deps: [k("e"), k("y")] },
        ],
        next: impossibleCode,
        forced: ["y"],
      },
      swaps,
    );
    const world = defineWorld(scenario.types);
    const runtime = createRuntime({ registry: world.registry });
    await runtime.deploy("v0", world.declare(scenario.old, {}));
    // d is replaced create-first, and e moves to the replacement. z fails,
    // so the cleanup does not run, and d keeps its retired instance.
    const previous: CodeResource[] = [
      { id: "y", type: "Y", deps: [] },
      { id: "d", type: "D", deps: [] },
      { id: "e", type: "E", deps: [n("d")] },
      { id: "z", type: "Z", deps: [] },
      ...swaps.old,
    ];
    world.failing.add("create z");
    await expect(
      runtime.deploy("v1", world.declare(previous, {})),
    ).rejects.toThrow("create z failed");
    await runtime.abandon("v1");
    world.calls.length = 0;

    const paths = Object.fromEntries(
      scenario.forced.map((id) => [id, "/new/"]),
    );
    const error = await runtime
      .deploy("next", world.declare(scenario.next, paths))
      .catch((error: unknown) => error);
    // Only y failed, so deploy throws its error as it is.
    expect((error as Error).message).toContain(
      "Deploy cannot order the changes to d and e for a delete-first replace of y",
    );
    expect(world.calls.filter((call) => / [yde]$/.test(call))).toEqual([]);
    expect(
      world
        .mismatches(scenario.next, paths)
        .filter((problem) => !/^[yde] /.test(problem)),
    ).toEqual([]);

    // The previous version's deploy deletes the retired instance, and this
    // version then converges.
    await runtime.abandon("next");
    world.failing.clear();
    await runtime.deploy("previous", world.declare(previous, {}));
    await runtime.deploy("again", world.declare(scenario.next, paths));
    expect(world.mismatches(scenario.next, paths)).toEqual([]);
    runtime.close();
  });

  it("finishes the other swaps when an operation of one of them fails, and converges on the next deploy", async () => {
    const scenario = copies(chainOfFour, 10);
    const { world, runtime, paths, error } = await deploy(scenario, [
      "delete c4x5",
    ]);

    expect(error).toMatchObject({
      failed: [{ resourceId: "c4x5" }],
    });
    expect(
      world
        .mismatches(scenario.next, paths)
        .filter((problem) => !problem.startsWith("c4")),
    ).toEqual([]);
    await runtime.abandon("next");
    await runtime.deploy("again", world.declare(scenario.next, paths));
    expect(world.mismatches(scenario.next, paths)).toEqual([]);
    runtime.close();
  });
});
