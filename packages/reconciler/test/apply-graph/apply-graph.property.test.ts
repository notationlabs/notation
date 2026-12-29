/**
 * Random scenarios for the apply graph, ported from the generator of the
 * cascade model (`gen2.ts` on branch `investigate/dag-cascade`). Each
 * scenario deploys an old version of the code, and then a next version that
 * moves and reverses edges, removes resources and forces replaces. The next
 * deploy must build a graph without a loop and converge. Otherwise it must
 * refuse before any change, and plan must refuse with the same message.
 * When a failure is injected, each resource that neither failed nor was
 * blocked must hold only live keys, and the deploy after it must converge.
 * After a failed delete, those that failed or were blocked must too, except
 * for a key that the next version of the code no longer takes.
 * Plan must build the graph that deploy runs, and replace what deploy
 * replaces. The scenarios with credentials add producers of a key that a
 * rotate revokes, sources of a key that deploy loads, and consumers that
 * take those keys. The scenarios of the
 * deploys after a failed deploy fail one random operation, and must then
 * converge within three deploys, of the same code or of code that also
 * replaces other resources.
 *
 * `APPLY_GRAPH_RANDOM`, `APPLY_GRAPH_RANDOM_FAILURES`,
 * `APPLY_GRAPH_RANDOM_AFTER_FAILURE` and `APPLY_GRAPH_RANDOM_GRAPHS` set the
 * number of scenarios of each kind,
 * `APPLY_GRAPH_RANDOM_SEED` the first seed, `APPLY_GRAPH_RANDOM_MUTATE` the
 * share of resources that the next code changes,
 * `APPLY_GRAPH_RANDOM_TIMEOUT` the limit of each test in milliseconds, and
 * `APPLY_GRAPH_RANDOM_REPORT` a file to which each test appends its counts,
 * with the number of distinct scenarios, its refusals, and the resources
 * that held a revoked key after a failure.
 */
import { appendFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { buildApplyGraph, type ApplyGraph } from "../../src/apply-graph";
import { credentialConsumers } from "../../src/credentials";
import {
  ResourceCycleError,
  assertCycleDeletesOrdered,
  orderDeployUnits,
  type DeployUnit,
} from "../../src/cycles";
import type { Plan } from "../../src/plan";
import { ResourcesFailedError } from "../../src/durable";
import { createPlan } from "../../src/planner";
import { findReportedError } from "../../src/reported-error";
import type { ResourceRegistry } from "../../src/resource-registry";
import {
  defineWorld,
  type CodeResource,
  type Op,
  type Scenario,
} from "../helpers/fake-cloud";
import { createRuntime } from "../helpers/in-memory-runtime";
import {
  GRAPH_COUNT,
  MUTATE,
  SEED,
  TIMEOUT,
  cycleOf,
  named,
  randomScenario,
  recordsOf,
  report,
  rng,
  withOutputs,
} from "../helpers/random-scenarios";
import { unsafeDeletes } from "../helpers/unsafe-deletes";

// Each apply graph that plan or deploy builds, with what it was built from,
// so that a test can check that plan builds the graph that deploy runs.
const builtGraphs = vi.hoisted(
  () =>
    [] as {
      graph: ApplyGraph;
      opts: Parameters<typeof buildApplyGraph>[0];
    }[],
);
vi.mock("../../src/apply-graph", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/apply-graph")>();
  return {
    ...actual,
    buildApplyGraph: (opts: Parameters<typeof actual.buildApplyGraph>[0]) => {
      const graph = actual.buildApplyGraph(opts);
      builtGraphs.push({ graph, opts });
      return graph;
    },
  };
});

const COUNT = Number(process.env.APPLY_GRAPH_RANDOM ?? 150);
const FAILURE_COUNT = Number(process.env.APPLY_GRAPH_RANDOM_FAILURES ?? 15);
const AFTER_FAILURE_COUNT = Number(
  process.env.APPLY_GRAPH_RANDOM_AFTER_FAILURE ?? 300,
);

type Outcome =
  | { kind: "skipped"; version: "old" | "next"; reason: string }
  | {
      kind: "converged";
      failed?: boolean;
      /**
       * The resources that neither failed nor were blocked in the deploy
       * that failed, and that hold a key that a rotate revoked.
       */
      revoked?: string[];
      /** With `revoked`, the failure that was injected. */
      after?: string;
      /** Whether an earlier deploy failed with `isLateReplace`. */
      lateReplace?: boolean;
      /** Whether the deploy that converged rotated a key. */
      rotated?: boolean;
    }
  /** Three deploys in a row failed with `isLateReplace`. */
  | { kind: "late replace"; message: string }
  | { kind: "refused"; message: string; after?: string }
  /** The deploy refused only replaces that `isKnownRefusal` allows. */
  | { kind: "known refusal"; message: string };

/**
 * Whether the next code of `scenario` puts the resource `id` in the cycle of
 * a placeholder in `units`, and the old code did not.
 */
function joinsCycle(scenario: Scenario, units: DeployUnit[], id: string) {
  const unit = units.find(({ members }) => members.some((m) => m.id === id));
  return (unit?.placeholders ?? []).some(
    (placeholder) => !cycleOf(scenario.old, placeholder.id).has(id),
  );
}

/**
 * The replaces that `graph` refuses, without those that it is known to
 * refuse: every resource of the refused replaces joins the cycle of a
 * placeholder. In code, each member of a cycle reaches every other, so a
 * record that blocks the delete of such a resource is never "apply before",
 * and an order that exists can be missed.
 */
function refusedReplaces(
  graph: ApplyGraph,
  units: DeployUnit[],
  scenario: Scenario,
): ResourceCycleError[] {
  return [...graph.unorderable.keys()].every((id) =>
    joinsCycle(scenario, units, id),
  )
    ? []
    : [...graph.unorderable.values()];
}

/**
 * Whether a deploy that threw `error` failed only for the replaces of
 * resources that join the cycle of a placeholder, in one of the ways that
 * `buildApplyGraph` is known to leave open in the graph that it ran:
 *
 * - Deploy refused the replace because a placeholder still uses a record
 *   that it deletes (`placeholderUseError`).
 * - The graph refused the replace (`refusedReplaces`).
 *
 * Such a deploy may fail each time. Any other failure is a bug.
 */
function isKnownRefusal(
  error: unknown,
  scenario: Scenario,
  { graph, opts }: (typeof builtGraphs)[number],
): boolean {
  if (error === undefined) return false;
  const messages =
    error instanceof ResourcesFailedError
      ? error.failed.map(({ message }) => message)
      : [(error as Error).message];
  const inUse = [...graph.placeholderUses.keys()].map(
    (id) => `Deploy cannot replace ${id}, which is in a cycle with`,
  );
  const refusals =
    refusedReplaces(graph, opts.units, scenario).length === 0
      ? [...graph.unorderable.values()].map(({ message }) => message)
      : [];
  return messages.every((message) =>
    [...inUse, ...refusals].some((known) => message.includes(known)),
  );
}

/**
 * Returns the IDs of the resources that a plan replaces. `certain` has the
 * resources that a known value replaces, and the resources that deploy
 * deletes and creates again because they block the delete of a resource in
 * `certain`. `possible` also has the resources that a value unknown until
 * deploy can replace, and those that deploy deletes for one of them.
 */
function plannedReplaces(plan: Plan) {
  const replaces = plan.nodes.filter(({ decision }) =>
    ["replace", "drift-replace"].includes(decision),
  );
  const certain = new Set(
    replaces
      .filter(({ replaceFields = [] }) => replaceFields.some((f) => f.known))
      .map(({ id }) => id),
  );
  for (let size = -1; size !== certain.size;) {
    size = certain.size;
    for (const { id, replacedDependency } of replaces) {
      if (replacedDependency && certain.has(replacedDependency)) {
        certain.add(id);
      }
    }
  }
  return {
    certain: [...certain].sort(),
    possible: [...new Set(replaces.map(({ id }) => id))].sort(),
  };
}

const deployedReplaces = (calls: string[]) =>
  [
    ...new Set(
      calls
        .filter((call) => call.startsWith("create "))
        .map((call) => call.slice("create ".length))
        .filter((id) => calls.includes(`delete ${id}`)),
    ),
  ].sort();

/**
 * The replaces that a plan called possible and not certain, and that the
 * deploy of the same code made or did not make.
 */
const unsureReplaces = { made: 0, notMade: 0 };

/**
 * Deploys `scenario.old`, then `scenario.next` with `failure` injected and,
 * after a failure, `scenario.next` again. Checks that plan refuses when the
 * deploy refuses, that a refusal changes nothing, and that a deploy without
 * a failure replaces the resources that plan says it replaces, and only
 * those that plan says it can replace. Each deploy of the next code runs
 * in a new process, which has no key in memory, so that a resource that
 * takes a key needs a rotate.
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
      // Deploy refuses some shapes of cycle before any change, for example
      // a cycle whose members block each other's delete.
      expect(ResourceCycleError.is(old)).toBe(true);
      return {
        kind: "skipped",
        version: "old",
        reason: (old as Error).message,
      };
    }
    expect(world.mismatches(scenario.old, {})).toEqual([]);

    /**
     * Deploys the next code, and returns its error, with whether it is a
     * known refusal and whether plan built a graph. Checks that a refusal
     * changed nothing and that plan refuses with the same message, and
     * otherwise that plan built the graph that deploy ran.
     */
    const deployNext = async (executionId: string) => {
      builtGraphs.length = 0;
      let plan: Plan | undefined;
      const planError = await createPlan({
        resources: world.declare(scenario.next, paths),
        state: runtime.state,
        app: "shop",
        stage: "prod",
        registry: world.registry,
      })
        .then((result) => {
          plan = result;
        })
        .catch((error: unknown) => error);
      const planGraphs = builtGraphs.splice(0);
      world.calls.length = 0;
      const error = await runtime
        .nextProcess(executionId, world.declare(scenario.next, paths))
        .then(() => undefined)
        .catch((error: unknown) => error);
      const deployGraphs = builtGraphs.splice(0);
      expect(String((error as Error | undefined)?.message)).not.toContain(
        "This is a bug in the reconciler",
      );
      if (ResourceCycleError.is(error)) {
        expect(world.calls).toEqual([]);
        expect((planError as Error | undefined)?.message).toBe(error.message);
        return {
          error,
          knownRefusal: false,
          graphsBuilt: planGraphs.length > 0,
        };
      }
      if (ResourceCycleError.is(planError)) {
        // A replace whose cascade has no order: plan refuses it, and deploy
        // fails that resource, with the error as the cause, after it may
        // have changed others.
        // An injected failure can block the resource before it decides.
        if (!failure) {
          expect(lazyRefusals(error)).toContain(planError.message);
        }
        return {
          error: planError,
          knownRefusal: isKnownRefusal(error, scenario, deployGraphs[0]!),
          graphsBuilt: true,
        };
      }
      expect(planError).toBeUndefined();
      expect(planGraphs).toHaveLength(1);
      expect(deployGraphs.length).toBeGreaterThan(0);
      for (const { graph } of deployGraphs) {
        expect(graph).toEqual(planGraphs[0]!.graph);
      }
      // Only a deploy without an error is compared with the plan, because a
      // failure can stop a replace halfway.
      if (error === undefined) {
        const deployed = deployedReplaces(world.calls);
        const { certain, possible } = plannedReplaces(plan!);
        expect(certain.filter((id) => !deployed.includes(id))).toEqual([]);
        expect(deployed.filter((id) => !possible.includes(id))).toEqual([]);
        const destroyed = new Set([
          ...possible,
          ...plan!.nodes
            .filter(({ decision }) =>
              ["delete-orphan", "delete-retired"].includes(decision),
            )
            .map(({ id }) => id),
        ]);
        expect(
          world.calls.filter(
            (call) =>
              call.startsWith("delete ") &&
              !destroyed.has(call.slice("delete ".length)),
          ),
        ).toEqual([]);
        unsureReplaces.made += deployed.filter(
          (id) => !certain.includes(id),
        ).length;
        unsureReplaces.notMade += possible.filter(
          (id) => !deployed.includes(id),
        ).length;
      }
      return {
        error,
        knownRefusal: isKnownRefusal(error, scenario, planGraphs[0]!),
        graphsBuilt: true,
      };
    };

    /**
     * Checks the cloud after a deploy of the next code succeeded, and returns
     * `outcome`. No instance, retired or not, may hold a revoked key. A deploy
     * of the same code in the same process, which holds the keys, changes
     * nothing, and destroy then deletes every instance.
     */
    const settled = async (outcome: Outcome): Promise<Outcome> => {
      expect(world.revokedReachable()).toEqual([]);
      // A failure that the deploys never reached would fail these instead.
      world.failing.clear();
      world.calls.length = 0;
      await runtime.deploy("repeat", world.declare(scenario.next, paths));
      expect(world.calls.filter((call) => !call.startsWith("load "))).toEqual(
        [],
      );
      await runtime.destroy("destroy", world.declare(scenario.next, paths));
      expect([...world.live.values()].map(({ rid }) => rid)).toEqual([]);
      return outcome;
    };

    if (failure) world.failing.add(`${failure.op} ${failure.rid}`);
    const {
      error: first,
      knownRefusal,
      graphsBuilt,
    } = await deployNext("next");
    if (knownRefusal) {
      return { kind: "known refusal", message: (first as Error).message };
    }
    if (ResourceCycleError.is(first)) {
      // Deploy also refuses some shapes of cycle in the next code, as above.
      // It does so before it builds a graph.
      return graphsBuilt
        ? { kind: "refused", message: first.message }
        : { kind: "skipped", version: "next", reason: first.message };
    }
    if (!failure || world.failing.size > 0) {
      // No failure, or one that this deploy never reached.
      if (isLateReplace(first)) {
        // Each deploy of some scenarios fails like this. See the known limits
        // in docs/internals/durable-execution.md.
        for (const executionId of ["again", "and again"]) {
          await runtime.abandon("next");
          const { error } = await deployNext(executionId);
          if (isLateReplace(error)) continue;
          expect(error).toBeUndefined();
          expect(world.mismatches(scenario.next, paths)).toEqual([]);
          return await settled({ kind: "converged", lateReplace: true });
        }
        return { kind: "late replace", message: (first as Error).message };
      }
      expect(first).toBeUndefined();
      expect(world.mismatches(scenario.next, paths)).toEqual([]);
      return await settled({
        kind: "converged",
        rotated: rotated(world.calls),
      });
    }
    const revoked = world.revokedHeld(scenario.next, notApplied(first));
    if (failure.op === "delete") {
      // A resource that the cloud refused to delete is still live, and so are
      // those that its failure blocked. Each must have the current key of the
      // producers that it takes a key from in both versions of the code.
      const taken = new Set(
        scenario.next.flatMap(({ id, deps }) =>
          deps.filter((dep) => dep.credential).map((dep) => `${id} ${dep.id}`),
        ),
      );
      const kept = world
        .revokedHeld(scenario.next, new Set())
        .filter((problem) => {
          const [id, keys] = problem.split(" holds ");
          return keys!
            .split(",")
            .some((key) =>
              taken.has(`${id} ${key.slice(0, key.indexOf("#"))}`),
            );
        });
      expect(kept).toEqual([]);
    }
    await runtime.abandon("next");
    const { error: again, knownRefusal: refusedAgain } =
      await deployNext("again");
    if (refusedAgain) {
      return { kind: "known refusal", message: (again as Error).message };
    }
    if (ResourceCycleError.is(again)) {
      return {
        kind: "refused",
        message: again.message,
        after: `${failure.op} ${failure.rid}`,
      };
    }
    expect(again).toBeUndefined();
    expect(world.mismatches(scenario.next, paths)).toEqual([]);
    return await settled({
      kind: "converged",
      failed: true,
      rotated: rotated(world.calls),
      ...(revoked.length > 0
        ? { revoked, after: `${failure.op} ${failure.rid}` }
        : {}),
    });
  } finally {
    runtime.close();
  }
}

/**
 * Whether a deploy failed only for replaces that it decided after a rotation
 * changed an output, when it could no longer delete the records that block
 * them. Such a deploy fails instead of leaving a resource with an old output.
 */
function isLateReplace(error: unknown): boolean {
  if (error === undefined) return false;
  const messages =
    error instanceof ResourcesFailedError
      ? error.failed.map(({ message }) => message)
      : [(error as Error).message];
  return messages.every((message) =>
    /Cannot replace \S+ in this deploy: /.test(message),
  );
}

/**
 * The resources that a deploy that threw `error` reports as failed or
 * blocked. A deploy with one failure and nothing blocked throws the
 * failure's own error.
 */
function notApplied(error: unknown): Set<string> {
  if (error instanceof ResourcesFailedError) {
    return new Set(
      [...error.failed, ...error.blocked].map(({ resourceId }) => resourceId),
    );
  }
  const reported = findReportedError(error)?.reportedOperation.resourceId;
  const named = /^(?:create|update|delete) (\S+) failed$/.exec(
    (error as Error).message,
  )?.[1];
  const resourceId = reported ?? named;
  if (!resourceId) throw error;
  return new Set([resourceId]);
}

/**
 * The messages of the `ResourceCycleError`s with which a deploy that threw
 * `error` failed a resource whose delete-first replace has no order.
 */
function lazyRefusals(error: unknown): string[] {
  if (error instanceof ResourcesFailedError) {
    return error.failed.map(({ message }) => message);
  }
  const { cause } = (error ?? {}) as { cause?: unknown };
  return ResourceCycleError.is(cause) ? [cause.message] : [];
}

/**
 * Whether a deploy that threw `error` failed only for replaces that the graph
 * refuses because of retired instances that a failed deploy left: without
 * those instances, the graph has an order for each of them. See "Known
 * Limits" in `docs/internals/durable-execution.md`.
 */
function isRetiredRefusal(
  error: Error,
  { graph, opts }: (typeof builtGraphs)[number],
): boolean {
  const withoutRetired = buildApplyGraph({
    ...opts,
    records: opts.records.map((record) => ({ ...record, retired: undefined })),
  });
  const refusals = [...graph.unorderable]
    .filter(([id]) => !withoutRetired.unorderable.has(id))
    .map(([, { message }]) => message);
  const messages =
    error instanceof ResourcesFailedError
      ? error.failed.map(({ message }) => message)
      : [error.message];
  return messages.every((message) =>
    refusals.some((refusal) => message.includes(refusal)),
  );
}

const rotated = (calls: string[]) =>
  calls.some((call) => call.startsWith("rotate "));

/**
 * What the deploys after a failed deploy reached: convergence after
 * `retries` failed deploys, or no convergence after three. `left over`
 * means that a deploy succeeded but the cloud does not match the code, or
 * an instance in it holds a revoked key, and
 * `known refusal` that the third deploy failed as `isKnownRefusal` says.
 * `retired refusal` means that it failed as `isRetiredRefusal` says, and that
 * the old code and then the next code converged after it.
 */
type AfterFailure =
  | { kind: "skipped"; reason: string }
  | { kind: "converged"; retries: number }
  | {
      kind: "stuck" | "left over" | "known refusal" | "retired refusal";
      errors: string[];
      left: string[];
    };

/**
 * Deploys `scenario.old`, then `scenario.next` with a random operation made
 * to fail once, and then the next code again, up to three times, until a
 * deploy succeeds. With `extra`, the deploys after the failure also replace
 * a random 30% of the resources, by a new path. Without `cycle`, the draws
 * from `r` are those of the probe of the investigation
 * `deploy-after-failure`, so that a seed gives the same scenarios.
 */
async function runAfterFailure(
  r: () => number,
  {
    cycle,
    extra,
    credentials = false,
  }: { cycle: boolean; extra: boolean; credentials?: boolean },
): Promise<{ scenario: Scenario; failure: string; outcome: AfterFailure }> {
  const scenario = randomScenario(r, { cycle, mutate: MUTATE, credentials });
  const ids = [
    ...new Set([...scenario.old, ...scenario.next].map(({ id }) => id)),
  ];
  const rid = ids[Math.floor(r() * ids.length)]!;
  const op = (["create", "update", "delete"] as Op[])[Math.floor(r() * 3)]!;
  const failure = `${op} ${rid}`;
  const world = defineWorld(scenario.types);
  const runtime = createRuntime({ registry: world.registry });
  const deploy = (executionId: string, code: CodeResource[], paths = {}) =>
    runtime.deploy(executionId, world.declare(code, paths)).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
  try {
    const paths: Record<string, string> = Object.fromEntries(
      scenario.forced.map((id) => [id, "/new/"]),
    );
    const old = await deploy("old", scenario.old);
    if (old) {
      return {
        scenario,
        failure,
        outcome: { kind: "skipped", reason: "old version refused" },
      };
    }
    world.failing.add(failure);
    const first = await deploy("next", scenario.next, paths);
    if (world.failing.size > 0) {
      return {
        scenario,
        failure,
        outcome: { kind: "skipped", reason: "failure not reached" },
      };
    }
    if (first) await runtime.abandon("next");
    if (extra) {
      for (const { id } of scenario.next) {
        if (r() < 0.3) paths[id] = "/third/";
      }
    }
    const errors: string[] = [];
    let knownRefusal = false;
    let retiredRefusal = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      builtGraphs.length = 0;
      const error = await deploy(`again${attempt}`, scenario.next, paths);
      if (!error) break;
      const built = builtGraphs.at(-1);
      knownRefusal = built ? isKnownRefusal(error, scenario, built) : false;
      retiredRefusal = built ? isRetiredRefusal(error, built) : false;
      expect(error.message).not.toContain("This is a bug in the reconciler");
      errors.push(error.message);
      await runtime.abandon(`again${attempt}`);
    }
    const left = [
      ...world.mismatches(scenario.next, paths),
      ...world.revokedReachable(),
    ];
    if (errors.length === 3 && !knownRefusal && retiredRefusal) {
      // The way out that the error names. The deploy of the old code can fail
      // too, and still delete the retired instance.
      if (await deploy("back", scenario.old)) await runtime.abandon("back");
      const error = await deploy("forward", scenario.next, paths);
      retiredRefusal =
        !error && world.mismatches(scenario.next, paths).length === 0;
    }
    const outcome: AfterFailure =
      errors.length === 3
        ? {
            kind: knownRefusal
              ? "known refusal"
              : retiredRefusal
                ? "retired refusal"
                : "stuck",
            errors,
            left,
          }
        : left.length > 0
          ? { kind: "left over", errors, left }
          : { kind: "converged", retries: errors.length };
    return { scenario, failure, outcome };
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
 * The tally of the outcomes, and each refusal, each known refusal and each
 * failure after which a resource held a revoked key, with its scenario.
 */
function tally() {
  const counts = new Map<string, number>();
  const flagged: { scenario: Scenario; outcome: Outcome }[] = [];
  const distinct = new Set<string>();
  return {
    counts,
    flagged,
    distinct,
    add(scenario: Scenario, outcome: Outcome) {
      distinct.add(JSON.stringify(scenario));
      const key =
        outcome.kind === "skipped"
          ? `${outcome.version} version refused`
          : outcome.kind === "converged" && outcome.failed
            ? "converged after a failure"
            : outcome.kind === "converged" && outcome.lateReplace
              ? "converged after a late replace"
              : outcome.kind;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (outcome.kind === "converged" && outcome.rotated) {
        counts.set("rotated", (counts.get("rotated") ?? 0) + 1);
      }
      if (outcome.kind === "converged" && outcome.revoked) {
        counts.set(
          "held a revoked key after a failure",
          (counts.get("held a revoked key after a failure") ?? 0) + 1,
        );
      }
      if (
        outcome.kind === "refused" ||
        outcome.kind === "known refusal" ||
        outcome.kind === "late replace" ||
        (outcome.kind === "converged" && outcome.revoked)
      ) {
        flagged.push({ scenario, outcome });
      }
    },
    report(label: string) {
      const path = process.env.APPLY_GRAPH_RANDOM_REPORT;
      if (!path) return;
      const lines = [
        JSON.stringify({
          label,
          counts: { ...Object.fromEntries(counts), distinct: distinct.size },
        }),
        ...flagged.map((entry) => JSON.stringify(entry)),
      ];
      appendFileSync(path, `${lines.join("\n")}\n`);
    },
  };
}

/**
 * Lists the `del-for` nodes of a graph, each with whether it deletes only
 * retired instances. This flag shows the choice between "apply before" and
 * "delete before".
 */
const cascadesOf = (graph: ApplyGraph) =>
  graph.nodes
    .filter((node) => node.kind === "del-for")
    .map((node) => `${node.id} ${Boolean(node.retiredOnly)}`)
    .sort();

/**
 * Two nodes of the same resource that neither waits for the other, if any.
 * Every node of a resource can write its record.
 */
function overlappingWriters(graph: ApplyGraph): [string, string] | undefined {
  // The graph is in a topological order, so the nodes before each are known.
  const earlier = new Map<string, Set<string>>();
  const writers = new Map<string, string[]>();
  for (const node of graph.nodes) {
    const before = new Set<string>();
    for (const { id } of node.after) {
      before.add(id);
      for (const other of earlier.get(id)!) before.add(other);
    }
    earlier.set(node.id, before);
    const others = writers.get(node.resourceId) ?? [];
    const overlap = others.find((id) => !before.has(id));
    if (overlap) return [overlap, node.id];
    writers.set(node.resourceId, [...others, node.id]);
  }
  return undefined;
}

/**
 * Builds the apply graphs of random states, and checks that each graph is in
 * a topological order, and that no two nodes can write a record at once. With `credentials`, it builds the graph with the
 * chains of the producers as deploy and plan do, and also without them.
 * Returns how many it built, a message for each graph that it refused or
 * that leaves out a cascade with no order, and the scenarios in which the
 * chains change a choice between "apply before" and "delete before".
 *
 * Without `retired`, it also returns the unsafe deletes that
 * `unsafeDeletes` finds. `unsafe` has a message for each graph with a delete
 * that must not be unsafe. `checked` counts the graphs in which deploy
 * checks each unsafe delete before it replaces the resource
 * (`UnsafeDelete.checked`). `refusedJoins` counts the graphs that refuse only replaces
 * of resources that join a cycle (see `refusedReplaces`).
 */
function buildRandomGraphs(opts: {
  cycle: boolean;
  seed: number;
  mutate: number;
  retired: boolean;
  credentials?: boolean;
}) {
  const r = rng(opts.seed + SEED);
  let built = 0;
  let chained = 0;
  const changed: Scenario[] = [];
  const refused: string[] = [];
  const unsafe: string[] = [];
  let checked = 0;
  let refusedJoins = 0;
  const distinct = new Set<string>();
  for (let index = 0; index < GRAPH_COUNT; index++) {
    // The graphs are not compared here, and a slow run builds too many to keep.
    builtGraphs.length = 0;
    const scenario = randomScenario(r, opts);
    distinct.add(JSON.stringify(scenario));
    const world = defineWorld(scenario.types);
    let units: DeployUnit[];
    const resources = world.declare(scenario.next, {});
    try {
      units = orderDeployUnits(resources);
      // Deploy and plan refuse these cycles before they build the graph.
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
    const credentials = opts.credentials
      ? credentialConsumers(resources)
      : undefined;
    let graph: ApplyGraph;
    try {
      graph = buildApplyGraph({
        units,
        records,
        registry: world.registry as ResourceRegistry,
        credentials,
      });
      if (credentials && credentials.length > 0) {
        const unchained = buildApplyGraph({
          units,
          records,
          registry: world.registry as ResourceRegistry,
        });
        const cascades = cascadesOf(graph);
        if (
          JSON.stringify(cascades) !== JSON.stringify(cascadesOf(unchained))
        ) {
          changed.push(scenario);
        }
        chained++;
      }
    } catch (error) {
      if (ResourceCycleError.is(error)) {
        refused.push(`${error.message}\n${named(scenario)}`);
        continue;
      }
      (error as Error).message +=
        `\nScenario: ${JSON.stringify(scenario)}\nRecords: ${JSON.stringify(records)}`;
      throw error;
    }
    const overlap = overlappingWriters(graph);
    if (overlap) {
      throw new Error(
        `${overlap.join(" and ")} can run at once\n${named(scenario)}\nRecords: ${JSON.stringify(records)}`,
      );
    }
    // A graph that leaves out a cascade with no order refuses the replace,
    // if deploy decides one, so it counts as refused.
    const [unorderable] = opts.retired
      ? graph.unorderable.values()
      : refusedReplaces(graph, units, scenario);
    if (unorderable) refused.push(`${unorderable.message}\n${named(scenario)}`);
    else if (graph.unorderable.size > 0) refusedJoins++;
    if (!opts.retired) {
      const found = unsafeDeletes({
        graph,
        units,
        records,
        registry: world.registry as ResourceRegistry,
        types: scenario.types,
      });
      const bugs = found.filter(({ checked }) => !checked);
      if (bugs.length > 0) {
        unsafe.push(`${JSON.stringify(bugs)}\n${named(scenario)}`);
      } else if (found.length > 0) {
        checked++;
      }
    }
    const placed = new Set<string>();
    for (const node of graph.nodes) {
      for (const { id } of node.after) expect(placed.has(id)).toBe(true);
      placed.add(node.id);
    }
    built++;
  }
  return {
    built,
    chained,
    changed,
    refused,
    unsafe,
    checked,
    refusedJoins,
    distinct: distinct.size,
  };
}

describe("apply graph, random scenarios", () => {
  // A generator that repeats, or ignores its seed, covers far fewer
  // scenarios than the counts below suggest.
  it("draws a different scenario each time, and different ones for each seed", () => {
    const distinct = new Set<string>();
    for (const seed of [0, 1, 2]) {
      const r = rng(seed);
      for (let index = 0; index < 20_000; index++) {
        distinct.add(
          JSON.stringify(randomScenario(r, { cycle: true, mutate: 0.5 })),
        );
      }
    }

    expect(distinct.size).toBeGreaterThan(0.99 * 60_000);
  }, 60_000);

  // These tests build graphs without a deploy, so that they cover many more
  // states. The records are those that a deploy of the old code writes.
  it.each([
    { name: "without cycles", cycle: false, seed: 5, mutate: 0.25 },
    { name: "without cycles", cycle: false, seed: 5, mutate: 0.9 },
    { name: "with a cycle", cycle: true, seed: 5, mutate: 0.25 },
    { name: "with a cycle", cycle: true, seed: 5, mutate: 0.9 },
  ])(
    "builds a graph without a loop, refuses no state and runs no unsafe delete, $name, with $mutate of the resources changed",
    (opts) => {
      const { built, refused, unsafe, checked, refusedJoins, distinct } =
        buildRandomGraphs({ ...opts, retired: false });
      report(`graphs, cycle: ${opts.cycle}, mutate: ${opts.mutate}`, {
        built,
        refused: refused.length,
        unsafe: unsafe.length,
        checked,
        refusedJoins,
        distinct,
      });

      expect(refused).toEqual([]);
      expect(unsafe).toEqual([]);
      expect(built).toBeGreaterThan(GRAPH_COUNT / 2);
    },
    TIMEOUT,
  );

  // A chain can nest one consumer's turn inside another's, so that every
  // order of the turns makes a loop, and the fallback then switches a pair
  // to "delete before" that the graph without the chains applies before.
  // The graph must still have no loop, and the scenario must deploy as plan
  // says and converge. The records are those that a deploy of the old code
  // writes, so a deploy of the scenario reaches the same state.
  it.each([
    { name: "without cycles", cycle: false, seed: 19, mutate: 0.5 },
    { name: "with a cycle", cycle: true, seed: 19, mutate: 0.5 },
  ])(
    "builds a graph without a loop with the credential chains, and deploys as plan says where a chain changes the deletes, $name",
    async (opts) => {
      const {
        built,
        chained,
        changed,
        refused,
        unsafe,
        checked,
        refusedJoins,
        distinct,
      } = buildRandomGraphs({ ...opts, retired: false, credentials: true });
      const outcomes = tally();
      for (const scenario of changed) {
        outcomes.add(scenario, await runNamed(scenario));
      }
      report(`graphs with credentials, cycle: ${opts.cycle}`, {
        built,
        chained,
        changed: changed.length,
        refused: refused.length,
        unsafe: unsafe.length,
        checked,
        refusedJoins,
        distinct,
      });
      outcomes.report(
        `deploys where a chain changes the deletes, cycle: ${opts.cycle}`,
      );

      expect(refused).toEqual([]);
      expect(unsafe).toEqual([]);
      expect(built).toBeGreaterThan(GRAPH_COUNT / 2);
      // A source takes no key, so fewer graphs have a consumer than with
      // only producers that rotate.
      expect(chained).toBeGreaterThan(built / 3);
      expect(outcomes.counts.get("refused")).toBeUndefined();
    },
    TIMEOUT,
  );

  // A retired instance can block the delete of a record that also blocks
  // the retired instance's delete. No order of the deletes allows this, so
  // the graph refuses it, or leaves out the cascade and refuses the replace.
  it.each([
    { name: "without cycles", cycle: false, seed: 9, mutate: 0.5 },
    { name: "with a cycle", cycle: true, seed: 9, mutate: 0.5 },
  ])(
    "builds a graph without a loop, or refuses with the resources named, when records keep retired instances, $name",
    (opts) => {
      const { built, refused, distinct } = buildRandomGraphs({
        ...opts,
        retired: true,
      });
      report(`graphs with retired instances, cycle: ${opts.cycle}`, {
        built,
        refused: refused.length,
        distinct,
      });

      for (const message of refused) {
        expect(message).toMatch(/^Deploy cannot order the changes to /);
      }
      expect(refused.length).toBeLessThan(built / 10);
    },
    TIMEOUT,
  );

  it.each([
    { name: "without cycles", cycle: false, seed: 7, credentials: false },
    { name: "with a cycle", cycle: true, seed: 11, credentials: false },
    {
      name: "without cycles, with credentials",
      cycle: false,
      seed: 23,
      credentials: true,
    },
    {
      name: "with a cycle, with credentials",
      cycle: true,
      seed: 29,
      credentials: true,
    },
  ])(
    "builds a graph without a loop and converges in one deploy, $name",
    async ({ cycle, seed, credentials }) => {
      const r = rng(seed + SEED);
      const outcomes = tally();
      for (let index = 0; index < COUNT; index++) {
        const scenario = randomScenario(r, {
          cycle,
          mutate: MUTATE,
          credentials,
        });
        outcomes.add(scenario, await runNamed(scenario));
      }
      outcomes.report(
        `no failures, cycle: ${cycle}, credentials: ${credentials}`,
      );
      if (credentials) {
        expect(outcomes.counts.get("rotated") ?? 0).toBeGreaterThan(0);
      }

      // Deploy refuses a cycle in which a resource reads a key of another
      // member, so more old versions are refused with credentials.
      const reached =
        COUNT -
        (outcomes.counts.get("old version refused") ?? 0) -
        (outcomes.counts.get("next version refused") ?? 0);
      expect(outcomes.counts.get("converged") ?? 0).toBeGreaterThan(
        reached / 2,
      );
      expect(outcomes.counts.get("refused")).toBeUndefined();
    },
    TIMEOUT,
  );

  // An update can change an output that another resource takes in a param
  // that forces a replace. Plan must show every replace and delete that this
  // leads to, without knowing whether the output changes.
  it.each([
    { name: "without cycles", cycle: false, seed: 41, credentials: false },
    { name: "with a cycle", cycle: true, seed: 43, credentials: false },
    {
      name: "without cycles, with credentials",
      cycle: false,
      seed: 47,
      credentials: true,
    },
    {
      name: "with a cycle, with credentials",
      cycle: true,
      seed: 53,
      credentials: true,
    },
  ])(
    "plans every delete of a deploy whose updates can change outputs, $name",
    async ({ cycle, seed, credentials }) => {
      const r = rng(seed + SEED);
      const outputs = rng(seed + SEED + 1);
      const outcomes = tally();
      Object.assign(unsureReplaces, { made: 0, notMade: 0 });
      for (let index = 0; index < COUNT; index++) {
        const scenario = withOutputs(
          randomScenario(r, { cycle, mutate: MUTATE, credentials }),
          outputs,
        );
        outcomes.add(scenario, await runNamed(scenario));
      }
      outcomes.report(
        `changed outputs, cycle: ${cycle}, credentials: ${credentials}`,
      );
      report(`unsure replaces, cycle: ${cycle}, credentials: ${credentials}`, {
        ...unsureReplaces,
      });

      expect(unsureReplaces.made).toBeGreaterThan(0);
      expect(unsureReplaces.notMade).toBeGreaterThan(0);
      expect(outcomes.counts.get("refused")).toBeUndefined();
    },
    TIMEOUT,
  );

  it.each([
    { name: "without cycles", cycle: false, seed: 17, credentials: false },
    { name: "with a cycle", cycle: true, seed: 13, credentials: false },
    {
      name: "without cycles, with credentials",
      cycle: false,
      seed: 31,
      credentials: true,
    },
    {
      name: "with a cycle, with credentials",
      cycle: true,
      seed: 37,
      credentials: true,
    },
  ])(
    "converges on the next deploy after a failure of any operation, $name",
    async ({ cycle, seed, credentials }) => {
      const r = rng(seed + SEED);
      const outcomes = tally();
      for (let index = 0; index < FAILURE_COUNT; index++) {
        const scenario = randomScenario(r, {
          cycle,
          mutate: MUTATE,
          credentials,
        });
        const ids = [
          ...new Set([...scenario.old, ...scenario.next].map(({ id }) => id)),
        ];
        for (const rid of ids) {
          for (const op of ["create", "update", "delete"] as Op[]) {
            outcomes.add(scenario, await runNamed(scenario, { op, rid }));
          }
        }
      }
      outcomes.report(`failures, cycle: ${cycle}, credentials: ${credentials}`);

      expect(
        outcomes.counts.get("converged after a failure") ?? 0,
      ).toBeGreaterThan(0);
      expect(outcomes.counts.get("refused")).toBeUndefined();
      expect(
        outcomes.flagged
          .map(({ outcome }) => outcome)
          .filter(({ kind }) => kind !== "known refusal"),
      ).toEqual([]);
    },
    TIMEOUT,
  );
  // A failed deploy can leave state that the deploy of the same code would
  // not: a cascade half done, an update that the sequential deploy of main
  // would not have reached, retired instances that the cleanup did not
  // delete. The deploys after it must converge, also when they replace
  // other resources. A few need a second deploy, when the first deletes the
  // retired instances that block a replace.
  it.each([
    { name: "without cycles", cycle: false, extra: false },
    { name: "with a cycle", cycle: true, extra: false },
    { name: "without cycles, with extra replaces", cycle: false, extra: true },
    { name: "with a cycle, with extra replaces", cycle: true, extra: true },
    // Retired instances that hold a revoked key must be gone once a deploy
    // succeeds.
    {
      name: "without cycles, with credentials",
      cycle: false,
      extra: false,
      credentials: true,
    },
    {
      name: "with a cycle, with credentials",
      cycle: true,
      extra: false,
      credentials: true,
    },
  ])(
    "converges within three deploys after a failed deploy, $name",
    async ({ cycle, extra, credentials }) => {
      const r = rng(1 + SEED);
      const counts = new Map<string, number>();
      const flagged: unknown[] = [];
      for (let index = 0; index < AFTER_FAILURE_COUNT; index++) {
        const { scenario, failure, outcome } = await runAfterFailure(r, {
          cycle,
          extra,
          credentials,
        });
        const key =
          outcome.kind === "skipped"
            ? outcome.reason
            : outcome.kind === "converged"
              ? outcome.retries === 0
                ? "converged"
                : `converged after ${outcome.retries}`
              : outcome.kind;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        if (outcome.kind === "stuck" || outcome.kind === "left over") {
          flagged.push({ index, scenario, failure, ...outcome });
        }
      }
      const path = process.env.APPLY_GRAPH_RANDOM_REPORT;
      if (path) {
        appendFileSync(
          path,
          [
            JSON.stringify({
              label: `after a failure, cycle: ${cycle}, extra: ${extra}, credentials: ${Boolean(credentials)}, seed: ${1 + SEED}`,
              counts: Object.fromEntries(counts),
            }),
            ...flagged.map((entry) => JSON.stringify(entry)),
          ].join("\n") + "\n",
        );
      }

      expect(counts.get("converged") ?? 0).toBeGreaterThan(0);
      expect(flagged).toEqual([]);
      // An accepted limit, so a change that makes it common must fail here.
      expect(counts.get("retired refusal") ?? 0).toBeLessThanOrEqual(
        1 + AFTER_FAILURE_COUNT / 1000,
      );
    },
    TIMEOUT,
  );
});
