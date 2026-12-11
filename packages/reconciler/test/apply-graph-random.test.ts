/**
 * Random scenarios for the apply graph, ported from the generator of the
 * cascade model (`gen2.ts` on branch `investigate/dag-cascade`). Each
 * scenario deploys an old version of the code, and then a next version that
 * moves and reverses edges, removes resources and forces replaces. The next
 * deploy must build a graph without a loop and converge, or refuse before
 * any change, as plan does. With a failure injected, the deploy after it
 * must converge.
 *
 * `APPLY_GRAPH_RANDOM` and `APPLY_GRAPH_RANDOM_FAILURES` set the number of
 * scenarios of each kind, `APPLY_GRAPH_RANDOM_SEED` the first seed, and
 * `APPLY_GRAPH_RANDOM_REPORT` a file to which each test appends its counts
 * and its refusals.
 */
import { appendFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StateNode } from "@notation/state";
import { buildApplyGraph, type ApplyGraph } from "../src/apply-graph";
import {
  ResourceCycleError,
  assertCycleDeletesOrdered,
  orderDeployUnits,
  type DeployUnit,
} from "../src/cycles";
import { ResourcesFailedError } from "../src/durable/graph";
import { createPlan } from "../src/planner";
import type { ResourceRegistry } from "../src/resource-registry";
import {
  defineWorld,
  type CodeResource,
  type Dep,
  type Op,
  type Scenario,
  type TypeInfo,
} from "./apply-graph-world";
import { createRuntime } from "./credentials-runtime";

const COUNT = Number(process.env.APPLY_GRAPH_RANDOM ?? 150);
const FAILURE_COUNT = Number(process.env.APPLY_GRAPH_RANDOM_FAILURES ?? 15);
const GRAPH_COUNT = Number(process.env.APPLY_GRAPH_RANDOM_GRAPHS ?? 5000);
const SEED = Number(process.env.APPLY_GRAPH_RANDOM_SEED ?? 0);
// The share of resources whose edges the next code changes. `gen2.ts` used
// 0.25. More changes reach the states that need a fallback more often.
const MUTATE = Number(process.env.APPLY_GRAPH_RANDOM_MUTATE ?? 0.5);

function rng(seed: number) {
  let x = seed + 1;
  return () => (x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
}

/** Whether `from` reaches `to` through the dependencies of `code`. */
function reaches(code: CodeResource[], from: string, to: string): boolean {
  const byId = new Map(code.map((resource) => [resource.id, resource]));
  const seen = new Set<string>();
  const pending = [from];
  while (pending.length > 0) {
    for (const { id } of byId.get(pending.pop()!)?.deps ?? []) {
      if (id === to) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      pending.push(id);
    }
  }
  return false;
}

/** The resources in a cycle with `placeholder`, with it. */
function cycleOf(code: CodeResource[], placeholder: string): Set<string> {
  return new Set([
    placeholder,
    ...code
      .map(({ id }) => id)
      .filter(
        (id) =>
          reaches(code, placeholder, id) && reaches(code, id, placeholder),
      ),
  ]);
}

/**
 * Orders `code` so that each resource comes after its dependencies, but
 * for the dependencies of `placeholder` on the members of its cycle, which
 * the world then declares as contributions. Picks at random among the
 * resources that are ready.
 */
function order(
  code: CodeResource[],
  placeholder: string | undefined,
  r: () => number,
): CodeResource[] {
  const members = placeholder ? cycleOf(code, placeholder) : new Set();
  const left = [...code];
  const ordered: CodeResource[] = [];
  while (left.length > 0) {
    const ready = left.filter((resource) =>
      resource.deps.every(
        (dep) =>
          ordered.some(({ id }) => id === dep.id) ||
          (resource.id === placeholder && members.has(dep.id)),
      ),
    );
    const pick = ready[Math.floor(r() * ready.length)]!;
    ordered.push(pick);
    left.splice(left.indexOf(pick), 1);
  }
  return ordered;
}

/** Fisher-Yates, with `r`. */
function shuffle<T>(items: T[], r: () => number): T[] {
  for (let index = items.length - 1; index > 0; index--) {
    const other = Math.floor(r() * (index + 1));
    [items[index], items[other]] = [items[other]!, items[index]!];
  }
  return items;
}

/** Old code, and a next version of it, as `gen2.ts` makes them. */
function randomScenario(
  r: () => number,
  { cycle, mutate }: { cycle: boolean; mutate: number },
): Scenario {
  const typeCount = 2 + Math.floor(r() * 4);
  const names = Array.from({ length: typeCount }, (_, t) => `T${t}`);
  const types: Record<string, TypeInfo> = {};
  for (const name of names) {
    types[name] = {
      // Unlike `gen2.ts`, a type can block its own type.
      blocks: names.filter((other) => r() < (other === name ? 0.2 : 0.4)),
      createFirst: r() < 0.4,
    };
  }
  const count = 3 + Math.floor(r() * 6);
  const old: CodeResource[] = [];
  for (let index = 0; index < count; index++) {
    old.push({
      id: `x${index}`,
      type: names[Math.floor(r() * typeCount)]!,
      deps: old
        .filter(() => r() < 0.35)
        .map(({ id }) => ({ id, key: r() < 0.4 })),
    });
  }
  let placeholder: string | undefined;
  if (cycle) {
    // The placeholder takes a contribution from a later resource that
    // depends on it.
    const p = Math.floor(r() * (count - 1));
    const m = p + 1 + Math.floor(r() * (count - 1 - p));
    const member = old[m]!;
    if (!reaches(old, member.id, `x${p}`)) {
      member.deps.push({ id: `x${p}`, key: r() < 0.4 });
    }
    old[p]!.deps.push({ id: member.id, key: false });
    placeholder = `x${p}`;
  }
  const members = placeholder ? cycleOf(old, placeholder) : new Set();

  // Some edges move, including to former dependents, and some resources go.
  // Unlike `gen2.ts`, the resources are changed in a random order, so that
  // a dependent can drop its edge before its dependency takes one to it.
  // In index order, the dependency always comes first and sees the old
  // edge, so no edge is ever reversed.
  const removed = new Set(
    old.filter(({ id }) => !members.has(id) && r() < 0.12).map(({ id }) => id),
  );
  const next = new Map(
    old
      .filter(({ id }) => !removed.has(id))
      .map((resource) => [
        resource.id,
        {
          ...resource,
          deps: resource.deps.filter(({ id }) => !removed.has(id)),
        },
      ]),
  );
  for (const resource of shuffle([...next.values()], r)) {
    if (r() >= mutate) continue;
    const kept = resource.deps.filter(
      ({ id }) => members.has(id) && members.has(resource.id),
    );
    const current = [...next.values()].map((other) =>
      other.id === resource.id ? { ...other, deps: [] } : other,
    );
    const fresh: Dep[] = [...next.keys()]
      .filter(
        (id) =>
          id !== resource.id &&
          !reaches(current, id, resource.id) &&
          r() < 0.35,
      )
      .map((id) => ({ id, key: r() < 0.4 }));
    next.set(resource.id, {
      ...resource,
      deps: [
        ...kept,
        ...fresh.filter(({ id }) => !kept.some((dep) => dep.id === id)),
      ],
    });
  }
  const nextCode = [...next.values()];
  const stillCycle =
    placeholder !== undefined && cycleOf(nextCode, placeholder).size > 1;
  return {
    types,
    old,
    next: order(nextCode, stillCycle ? placeholder : undefined, r),
    forced: nextCode.filter(() => r() < 0.3).map(({ id }) => id),
  };
}

type Outcome =
  | { kind: "skipped"; reason: string }
  | { kind: "converged"; failed?: boolean }
  | { kind: "refused"; message: string; after?: string }
  | { kind: "retired loop"; message: string };

/**
 * Whether `error` is the failure of a known bug outside the apply graph.
 * The retired instances of the members of a cycle depend on each other, and
 * the cleanup deletes such instances first, in storage order. So it can
 * delete one that the retired instance of another member, or of a resource
 * outside the cycle, still uses, and the next deploy fails the same way.
 */
function isRetiredLoop(error: unknown, scenario: Scenario): boolean {
  if (!(error instanceof Error)) return false;
  const messages = ResourcesFailedError.is(error)
    ? error.failed.map(({ message }) => message)
    : [error.message];
  return messages.every((message) => {
    const match =
      /^Cannot delete a retired instance of (\w+): \1 is in use by \w+\./.exec(
        message,
      );
    return match !== null && reaches(scenario.old, match[1]!, match[1]!);
  });
}

/**
 * Deploys `scenario.old`, then `scenario.next` with `failure` injected and,
 * after a failure, `scenario.next` again. Checks that plan refuses when the
 * deploy refuses, and that a refusal changes nothing.
 */
async function run(
  scenario: Scenario,
  failure?: { op: Op; rid: string },
): Promise<Outcome> {
  const world = defineWorld(scenario.types);
  const runtime = createRuntime({ registry: world.registry });
  try {
    const paths = Object.fromEntries(
      scenario.forced.map((id) => [id, "/new/"]),
    );
    const old = await runtime
      .deploy("old", world.declare(scenario.old, {}))
      .then(() => undefined)
      .catch((error: unknown) => error);
    if (old !== undefined) {
      // Deploy refuses the cycles of decision 5 before any change.
      expect(ResourceCycleError.is(old)).toBe(true);
      return { kind: "skipped", reason: (old as Error).message };
    }
    expect(world.mismatches(scenario.old, {})).toEqual([]);

    /**
     * Deploys the next code, and returns the error of a refusal, after it
     * checks that plan refuses with the same message and nothing changed.
     */
    const deployNext = async (executionId: string) => {
      const planError = await createPlan({
        resources: world.declare(scenario.next, paths),
        state: runtime.state,
        app: "shop",
        stage: "prod",
        registry: world.registry,
      })
        .then(() => undefined)
        .catch((error: unknown) => error);
      world.calls.length = 0;
      const error = await runtime
        .deploy(executionId, world.declare(scenario.next, paths))
        .then(() => undefined)
        .catch((error: unknown) => error);
      expect(String((error as Error | undefined)?.message)).not.toContain(
        "This is a bug in the reconciler",
      );
      if (ResourceCycleError.is(error)) {
        expect(world.calls).toEqual([]);
        expect((planError as Error | undefined)?.message).toBe(error.message);
        return error;
      }
      expect(planError).toBeUndefined();
      return error;
    };

    if (failure) world.failing.add(`${failure.op} ${failure.rid}`);
    const first = await deployNext("next");
    if (ResourceCycleError.is(first)) {
      return { kind: "refused", message: first.message };
    }
    if (!failure || world.failing.size > 0) {
      // No failure, or one that this deploy never reached.
      if (isRetiredLoop(first, scenario)) {
        return { kind: "retired loop", message: (first as Error).message };
      }
      expect(first).toBeUndefined();
      expect(world.mismatches(scenario.next, paths)).toEqual([]);
      return { kind: "converged" };
    }
    await runtime.abandon("next");
    const again = await deployNext("again");
    if (ResourceCycleError.is(again)) {
      return {
        kind: "refused",
        message: again.message,
        after: `${failure.op} ${failure.rid}`,
      };
    }
    if (isRetiredLoop(again, scenario)) {
      return { kind: "retired loop", message: (again as Error).message };
    }
    expect(again).toBeUndefined();
    expect(world.mismatches(scenario.next, paths)).toEqual([]);
    return { kind: "converged", failed: true };
  } finally {
    runtime.close();
  }
}

/** Runs `run`, and names the scenario in a failed expectation. */
async function runNamed(
  scenario: Scenario,
  failure?: { op: Op; rid: string },
): Promise<Outcome> {
  try {
    return await run(scenario, failure);
  } catch (error) {
    (error as Error).message +=
      `\nScenario: ${JSON.stringify(scenario)}` +
      (failure ? `\nFailure: ${failure.op} ${failure.rid}` : "");
    throw error;
  }
}

/**
 * The tally of the outcomes, and every refusal and retired loop with its
 * scenario.
 */
function tally() {
  const counts = new Map<string, number>();
  const refusals: { scenario: Scenario; outcome: Outcome }[] = [];
  return {
    counts,
    refusals,
    add(scenario: Scenario, outcome: Outcome) {
      const key =
        outcome.kind === "skipped"
          ? "old version refused"
          : outcome.kind === "converged" && outcome.failed
            ? "converged after a failure"
            : outcome.kind;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (outcome.kind === "refused" || outcome.kind === "retired loop") {
        refusals.push({ scenario, outcome });
      }
    },
    report(label: string) {
      const path = process.env.APPLY_GRAPH_RANDOM_REPORT;
      if (!path) return;
      const lines = [
        JSON.stringify({ label, counts: Object.fromEntries(counts) }),
        ...refusals.map((refusal) => JSON.stringify(refusal)),
      ];
      appendFileSync(path, `${lines.join("\n")}\n`);
    },
  };
}

/**
 * The records that a deploy of `code` writes. With `retired`, some records
 * of a type that is replaced create-first keep a retired instance with the
 * edges of an older version of the code, as a deploy whose cleanup did not
 * run leaves them.
 */
function recordsOf(
  scenario: Scenario,
  r: () => number,
  retired: boolean,
): StateNode[] {
  // An order of the older version, whose edges each point back in it.
  const older = shuffle(
    scenario.old.map(({ id }) => id),
    r,
  );
  return scenario.old.map(({ id, type, deps }) => ({
    version: 1,
    id,
    type: `test/apply-graph/${type}`,
    provider: "test",
    config: {},
    params: {},
    output: {},
    dependsOn: deps.map((dep) => dep.id),
    lastOperation: "create",
    lastOperationAt: "2026-01-01T00:00:00.000Z",
    ...(retired && scenario.types[type]!.createFirst && r() < 0.4
      ? {
          retired: [
            {
              params: {},
              output: {},
              dependsOn: older
                .slice(0, older.indexOf(id))
                .filter(() => r() < 0.4),
            },
          ],
        }
      : {}),
  })) as StateNode[];
}

/**
 * Builds the apply graph of random states, and checks that each is in a
 * topological order. Returns how many it built and how many it refused.
 */
function buildRandomGraphs(opts: {
  cycle: boolean;
  seed: number;
  mutate: number;
  retired: boolean;
}) {
  const r = rng(opts.seed + SEED);
  let built = 0;
  const refused: string[] = [];
  for (let index = 0; index < GRAPH_COUNT; index++) {
    const scenario = randomScenario(r, opts);
    const world = defineWorld(scenario.types);
    let units: DeployUnit[];
    try {
      units = orderDeployUnits(world.declare(scenario.next, {}));
      // As deploy and plan refuse the cycles of decision 5 first.
      for (const code of [scenario.old, scenario.next]) {
        for (const unit of orderDeployUnits(world.declare(code, {}))) {
          assertCycleDeletesOrdered(unit);
        }
      }
    } catch (error) {
      expect(ResourceCycleError.is(error)).toBe(true);
      continue;
    }
    const records = recordsOf(scenario, r, opts.retired);
    let graph: ApplyGraph;
    try {
      graph = buildApplyGraph({
        units,
        records,
        registry: world.registry as ResourceRegistry,
      });
    } catch (error) {
      if (ResourceCycleError.is(error)) {
        refused.push(error.message);
        continue;
      }
      (error as Error).message +=
        `\nScenario: ${JSON.stringify(scenario)}\nRecords: ${JSON.stringify(records)}`;
      throw error;
    }
    const placed = new Set<string>();
    for (const node of graph.nodes) {
      for (const { id } of node.after) expect(placed.has(id)).toBe(true);
      placed.add(node.id);
    }
    built++;
  }
  return { built, refused };
}

describe("apply graph, random scenarios", () => {
  // Without a deploy, so that it covers many more states: the records are
  // those that a deploy of the old code writes.
  it.each([
    { name: "without cycles", cycle: false, seed: 5, mutate: 0.25 },
    { name: "without cycles", cycle: false, seed: 5, mutate: 0.9 },
    { name: "with a cycle", cycle: true, seed: 5, mutate: 0.25 },
    { name: "with a cycle", cycle: true, seed: 5, mutate: 0.9 },
  ])(
    "builds a graph without a loop and refuses no state, $name, with $mutate of the resources changed",
    (opts) => {
      const { built, refused } = buildRandomGraphs({ ...opts, retired: false });

      expect(refused).toEqual([]);
      expect(built).toBeGreaterThan(GRAPH_COUNT / 2);
    },
    600_000,
  );

  // A retired instance can block the delete of a record that blocks its
  // own, which no order of the records' deletes allows.
  it.each([
    { name: "without cycles", cycle: false, seed: 9, mutate: 0.5 },
    { name: "with a cycle", cycle: true, seed: 9, mutate: 0.5 },
  ])(
    "builds a graph without a loop, or refuses with the resources named, when records keep retired instances, $name",
    (opts) => {
      const { built, refused } = buildRandomGraphs({ ...opts, retired: true });

      for (const message of refused) {
        expect(message).toMatch(/^Deploy cannot order the changes to /);
      }
      expect(refused.length).toBeLessThan(built / 10);
    },
    600_000,
  );

  it.each([
    { name: "without cycles", cycle: false, seed: 7 },
    { name: "with a cycle", cycle: true, seed: 11 },
  ])(
    "builds a graph without a loop and converges in one deploy, $name",
    async ({ cycle, seed }) => {
      const r = rng(seed + SEED);
      const outcomes = tally();
      for (let index = 0; index < COUNT; index++) {
        const scenario = randomScenario(r, { cycle, mutate: MUTATE });
        outcomes.add(scenario, await runNamed(scenario));
      }
      outcomes.report(`no failures, cycle: ${cycle}`);

      expect(outcomes.counts.get("converged") ?? 0).toBeGreaterThan(COUNT / 2);
      expect(outcomes.counts.get("refused")).toBeUndefined();
      if (!cycle) expect(outcomes.counts.get("retired loop")).toBeUndefined();
    },
    600_000,
  );

  it.each([
    { name: "without cycles", cycle: false, seed: 17 },
    { name: "with a cycle", cycle: true, seed: 13 },
  ])(
    "converges on the next deploy after a failure of any operation, $name",
    async ({ cycle, seed }) => {
      const r = rng(seed + SEED);
      const outcomes = tally();
      for (let index = 0; index < FAILURE_COUNT; index++) {
        const scenario = randomScenario(r, { cycle, mutate: MUTATE });
        const ids = [
          ...new Set([...scenario.old, ...scenario.next].map(({ id }) => id)),
        ];
        for (const rid of ids) {
          for (const op of ["create", "update", "delete"] as Op[]) {
            outcomes.add(scenario, await runNamed(scenario, { op, rid }));
          }
        }
      }
      outcomes.report(`failures, cycle: ${cycle}`);

      expect(
        outcomes.counts.get("converged after a failure") ?? 0,
      ).toBeGreaterThan(0);
      expect(outcomes.counts.get("refused")).toBeUndefined();
      if (!cycle) expect(outcomes.counts.get("retired loop")).toBeUndefined();
    },
    600_000,
  );
});
