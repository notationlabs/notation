/**
 * The workloads and adversarial schedules of the consumers of a credential
 * that deploy can rotate. They pin what the turns of the credential chain
 * guarantee today, so that a scheduler that lets consumers act at once, such
 * as one that batches their turns, can be checked against them:
 *
 * - No resource that neither failed nor was blocked is left on a revoked
 *   key, and no operation sends one. The fake cloud refuses a create or
 *   update that sends a revoked key, so a version that was not sent fails
 *   the deploy.
 * - A consumer that failed before a rotation keeps a live key, so its failure
 *   stops the rotation.
 * - Deploy deletes nothing that plan did not show.
 * - A deploy that succeeds has converged, and the deploy after it makes no
 *   call. Destroy leaves nothing.
 * - Work that does not take the credential finishes, also while a consumer
 *   is slow or has failed.
 * - A process that stops while siblings are in flight, delivered again or
 *   abandoned for a fresh deploy, creates no resource twice.
 *
 * The tests assert outcomes, not the shape of the graph. The few assertions
 * about order are marked `ORDER:`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplyGraph } from "../../src/apply-graph";
import { clearHeldCredentials } from "../../src/credentials";
import { createPlan } from "../../src/planner";
import {
  defineWorld,
  k,
  n,
  type CodeResource,
  type Dep,
  type Scenario,
  type TypeInfo,
} from "../helpers/fake-cloud";
import { createRuntime } from "../helpers/in-memory-runtime";

// While `chain.on` is set, plan and deploy build the graph of v0.34.0, in
// which every consumer takes a turn of its own: each producer counts as one
// with several credentials, whose consumers cannot share a batch. Each graph
// is kept, so that a test can check which shape a delivery ran.
const chain = vi.hoisted(() => ({ on: false, graphs: [] as ApplyGraph[] }));
vi.mock("../../src/apply-graph", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/apply-graph")>();
  return {
    ...actual,
    buildApplyGraph: (opts: Parameters<typeof actual.buildApplyGraph>[0]) => {
      const graph = actual.buildApplyGraph(
        chain.on
          ? {
              ...opts,
              credentials: opts.credentials?.map((entry) => ({
                ...entry,
                single: false,
              })),
            }
          : opts,
      );
      chain.graphs.push(graph);
      return graph;
    },
  };
});

const types: Record<string, TypeInfo> = {
  Token: { blocks: [], producer: true },
  // A consumer with a generated name, replaced create-first.
  Consumer: { blocks: [], createFirst: true },
  // A consumer replaced delete-first, whose delete a binding blocks.
  Pinned: { blocks: [] },
  Binding: { blocks: ["Pinned"] },
  // A consumer whose update moves an output that a reader takes.
  Moving: { blocks: [], createFirst: true, revision: "moves" },
  Reader: { blocks: [], createFirst: true },
  Free: { blocks: [] },
};

/** A dependency on the key of the producer `id`. */
const key = (id = "t"): Dep => ({ id, key: false, credential: true });

/**
 * A token `t`, `count` consumers of its key, `extra`, and three resources
 * `free<i>` that take no key. The consumers in `labelled`, and the free
 * resources when `freeLabelled`, link to `extra` in the next code, which is
 * an update that sends no key. The consumers in `forced` are renamed, so
 * they are replaced and receive the key, which a new process does not hold.
 */
function fan(
  count: number,
  {
    labelled = [],
    forced = [],
    freeLabelled = true,
  }: { labelled?: string[] | "all"; forced?: string[]; freeLabelled?: boolean },
): Scenario {
  const consumers = Array.from({ length: count }, (_, i) => `c${i}`);
  const free = ["free0", "free1", "free2"];
  const code = (next: boolean): CodeResource[] => [
    { id: "t", type: "Token", deps: [] },
    { id: "extra", type: "Free", deps: [] },
    ...consumers.map((id) => ({
      id,
      type: "Consumer",
      deps:
        next && (labelled === "all" || labelled.includes(id))
          ? [key(), n("extra")]
          : [key()],
    })),
    ...free.map((id) => ({
      id,
      type: "Free",
      deps: next && freeLabelled ? [n("extra")] : [],
    })),
  ];
  return { types, old: code(false), next: code(true), forced };
}

/** Deploys the old code of `scenario`, and returns what the tests need. */
async function start(
  scenario: Scenario,
  options: Parameters<typeof createRuntime>[0] = {},
) {
  const world = defineWorld(scenario.types);
  const runtime = createRuntime({ registry: world.registry, ...options });
  await runtime.deploy("old", world.declare(scenario.old, {}));
  expect(world.mismatches(scenario.old, {})).toEqual([]);
  world.calls.length = 0;
  const paths = Object.fromEntries(scenario.forced.map((id) => [id, "/new/"]));
  return {
    scenario,
    world,
    runtime,
    paths,
    next: () => world.declare(scenario.next, paths),
  };
}
type Harness = Awaited<ReturnType<typeof start>>;

/** The decisions after which deploy can delete an instance of a resource. */
const deleting = [
  "replace",
  "drift-replace",
  "delete-orphan",
  "delete-retired",
];

/**
 * Plans the next code, and then deploys it in a new process, as a deploy
 * after a crash or on another machine does, so that a replaced consumer
 * needs a rotation. Checks that deploy deleted only what plan showed.
 * Returns the error and the calls of the deploy.
 */
async function deployNext(h: Harness, executionId: string) {
  const plan = await createPlan({
    resources: h.next(),
    state: h.runtime.state,
    app: "shop",
    stage: "prod",
    registry: h.world.registry,
  });
  const shown = new Set(
    plan.nodes
      .filter(({ decision }) => deleting.includes(decision))
      .map(({ id }) => id),
  );
  h.world.calls.length = 0;
  const error = await h.runtime
    .nextProcess(executionId, h.next())
    .then(() => undefined)
    .catch((error: unknown) => error as Error);
  const calls = [...h.world.calls];
  expect(
    calls.filter(
      (call) =>
        call.startsWith("delete ") && !shown.has(call.slice("delete ".length)),
    ),
  ).toEqual([]);
  return { error, calls };
}

/**
 * The resources of the next code that the error of a deploy names, as
 * failed or blocked. Every other resource must hold only live keys.
 */
function named(h: Harness, error: Error | undefined): Set<string> {
  const message = String(error?.message ?? "");
  return new Set(
    h.scenario.next
      .map(({ id }) => id)
      .filter((id) => new RegExp(`\\b${id}\\b`).test(message)),
  );
}

/**
 * Checks the outcome of a deploy of the next code: no resource that neither
 * failed nor was blocked holds a revoked key, and a deploy that succeeded
 * has converged.
 */
function checkOutcome(h: Harness, error: Error | undefined) {
  expect(h.world.revokedHeld(h.scenario.next, named(h, error))).toEqual([]);
  if (!error) expect(h.world.mismatches(h.scenario.next, h.paths)).toEqual([]);
}

/**
 * Deploys the next code until it converges, at most twice, then checks that
 * one more deploy makes no call and that destroy leaves nothing.
 */
async function finish(h: Harness) {
  for (const executionId of ["finish", "finish again"]) {
    const { error } = await deployNext(h, executionId);
    checkOutcome(h, error);
    if (!error) break;
    await h.runtime.abandon(executionId);
  }
  expect(h.world.mismatches(h.scenario.next, h.paths)).toEqual([]);
  const { error, calls } = await deployNext(h, "quiet");
  expect(error).toBeUndefined();
  expect(calls).toEqual([]);
  clearHeldCredentials();
  await h.runtime.destroy("destroy", h.next());
  expect([...h.world.live.keys()]).toEqual([]);
  h.runtime.close();
}

/**
 * Replaces the parts of a step key that differ between runs: the ID of a
 * store instance, and the hash of credential versions in the key of a
 * refresh node.
 */
const normalize = (key: string) =>
  key
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "<id>")
    .replace(/:[0-9a-f]{16}(?=:|$)/g, ":<versions>");

const countOf = (calls: string[], call: string) =>
  calls.filter((made) => made === call).length;

beforeEach(() => {
  clearHeldCredentials();
});

describe("workloads of the consumers of a key that rotates", () => {
  it.each([
    { name: "label on all, no rotation", labelled: "all" as const, forced: [] },
    { name: "one of eight renamed", labelled: [], forced: ["c7"] },
    {
      name: "label on seven, the eighth renamed",
      labelled: "all" as const,
      forced: ["c7"],
    },
    {
      name: "the first and the last renamed",
      labelled: [],
      forced: ["c0", "c7"],
    },
    {
      name: "every consumer renamed",
      labelled: [],
      forced: ["c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7"],
    },
  ])(
    "$name: converges, rotates at most once, and creates each replacement once",
    async ({ labelled, forced }) => {
      const h = await start(fan(8, { labelled, forced }));

      const { error, calls } = await deployNext(h, "next");

      expect(error).toBeUndefined();
      checkOutcome(h, error);
      // A rotation revokes the key that every other consumer holds, so one
      // is enough for all the consumers that receive it.
      expect(countOf(calls, "rotate t")).toBe(forced.length > 0 ? 1 : 0);
      for (const id of forced) expect(countOf(calls, `create ${id}`)).toBe(1);
      // Every consumer that kept its instance is updated once with the new
      // key, and once more for a label.
      for (let i = 0; i < 8; i++) {
        const id = `c${i}`;
        if (forced.includes(id)) continue;
        const updates =
          (forced.length > 0 ? 1 : 0) + (labelled === "all" ? 1 : 0);
        expect(countOf(calls, `update ${id}`)).toBeLessThanOrEqual(updates);
      }
      await finish(h);
    },
  );

  it("refreshes, with both new keys at once, the consumers of two producers that both rotate", async () => {
    const both = [key("t"), key("u")];
    const code = (): CodeResource[] => [
      { id: "t", type: "Token", deps: [] },
      { id: "u", type: "Token", deps: [] },
      { id: "a", type: "Consumer", deps: both },
      { id: "b", type: "Consumer", deps: [key("t")] },
      { id: "c", type: "Consumer", deps: [key("u")] },
      { id: "d", type: "Consumer", deps: both },
    ];
    const h = await start({
      types,
      old: code(),
      next: code(),
      forced: ["d"],
    });

    const { error, calls } = await deployNext(h, "next");

    // The fake cloud refuses an update that sends one new key and one that
    // the other rotation revoked.
    expect(error).toBeUndefined();
    checkOutcome(h, error);
    expect(countOf(calls, "rotate t")).toBe(1);
    expect(countOf(calls, "rotate u")).toBe(1);
    await finish(h);
  });

  it("rotates for a consumer that takes another consumer's name, and replaces the dependent consumer after it", async () => {
    // `b` takes the name of `a` in a param that forces a replace, so the
    // two turns depend on each other.
    const code: CodeResource[] = [
      { id: "t", type: "Token", deps: [] },
      { id: "a", type: "Consumer", deps: [key()] },
      { id: "b", type: "Consumer", deps: [key(), k("a")] },
      { id: "c", type: "Consumer", deps: [key()] },
    ];
    const h = await start({ types, old: code, next: code, forced: ["a"] });

    const { error, calls } = await deployNext(h, "next");

    expect(error).toBeUndefined();
    checkOutcome(h, error);
    expect(countOf(calls, "create a")).toBe(1);
    expect(countOf(calls, "create b")).toBe(1);
    expect(countOf(calls, "rotate t")).toBe(1);
    await finish(h);
  });

  it("deletes the binding that blocks a consumer replaced delete-first, as plan shows, and creates it again with the consumer", async () => {
    const code: CodeResource[] = [
      { id: "t", type: "Token", deps: [] },
      { id: "a", type: "Consumer", deps: [key()] },
      { id: "p", type: "Pinned", deps: [key()] },
      { id: "bind", type: "Binding", deps: [k("p")] },
      { id: "b", type: "Consumer", deps: [key()] },
    ];
    const h = await start({ types, old: code, next: code, forced: ["p"] });

    const { error, calls } = await deployNext(h, "next");

    expect(error).toBeUndefined();
    checkOutcome(h, error);
    expect(countOf(calls, "delete bind")).toBe(1);
    expect(countOf(calls, "delete p")).toBe(1);
    // ORDER: the binding goes before the consumer it blocks.
    expect(calls.indexOf("delete bind")).toBeLessThan(
      calls.indexOf("delete p"),
    );
    await finish(h);
  });

  it("refreshes the members of a cycle, the placeholder in its second phase, after another consumer rotates", async () => {
    // `p` is the placeholder of the cycle of `p` and `m`. Both take the key,
    // `p` also through its contribution from `m`.
    const code: CodeResource[] = [
      { id: "t", type: "Token", deps: [] },
      { id: "p", type: "Consumer", deps: [key(), n("m")] },
      { id: "m", type: "Consumer", deps: [key(), n("p")] },
      { id: "c", type: "Consumer", deps: [key()] },
    ];
    for (const forced of [["c"], ["m"], ["p"]]) {
      clearHeldCredentials();
      const h = await start({ types, old: code, next: code, forced });

      const { error, calls } = await deployNext(h, "next");

      expect(error).toBeUndefined();
      checkOutcome(h, error);
      expect(countOf(calls, "rotate t")).toBe(1);
      await finish(h);
    }
  });

  it("gives a reader of a refreshed consumer's output the output after the refresh, also where the output forces a replace of the reader", async () => {
    const code = (pinned: boolean): CodeResource[] => [
      { id: "t", type: "Token", deps: [] },
      { id: "w", type: "Moving", deps: [key()] },
      {
        id: "r",
        type: "Reader",
        deps: [{ id: "w", key: pinned, output: "revision" }],
      },
      { id: "c", type: "Consumer", deps: [key()] },
    ];
    for (const pinned of [false, true]) {
      clearHeldCredentials();
      const h = await start({
        types,
        old: code(pinned),
        next: code(pinned),
        forced: ["c"],
      });

      const { error } = await deployNext(h, "next");

      // `mismatches` checks that `r` has the revision that `w` has now.
      expect(error).toBeUndefined();
      checkOutcome(h, error);
      await finish(h);
    }
  });
});

describe("a consumer that takes another consumer's output", () => {
  // From the review of the batches. `w` takes the key and the revision of
  // `a` in a param that forces a replace, and `bind` blocks its delete. `b`
  // is renamed, so the key rotates, and the refresh of `a` moves its
  // revision. If `w` decided before that refresh, it would decide a replace
  // on the old revision, which its repair node cannot undo while `bind`
  // blocks the delete. The update of `a` is slow, so that `w` would decide
  // first if nothing made it wait.
  it.each([
    ["b", "a"],
    ["a", "b"],
  ])(
    "decides after the refresh that moves the output, with the consumers declared as %s, %s",
    async (first, second) => {
      const consumer = (id: string): CodeResource =>
        id === "a"
          ? { id: "a", type: "Moving", deps: [key()] }
          : { id: "b", type: "Consumer", deps: [key()] };
      const code: CodeResource[] = [
        { id: "t", type: "Token", deps: [] },
        consumer(first),
        consumer(second),
        {
          id: "w",
          type: "Pinned",
          deps: [key(), { id: "a", key: true, output: "revision" }],
        },
        { id: "bind", type: "Binding", deps: [n("w")] },
      ];
      const h = await start({ types, old: code, next: code, forced: ["b"] });
      let release!: () => void;
      h.world.held.set(
        "update a",
        new Promise<void>((resolve) => (release = resolve)),
      );
      const timer = setTimeout(() => release(), 150);

      const { error } = await deployNext(h, "next");
      clearTimeout(timer);

      // `w` is replaced, once, with the revision after the refresh.
      expect(error).toBeUndefined();
      checkOutcome(h, error);
      await finish(h);
    },
  );
});

describe("the cause of a late replace in a batch", () => {
  // `w` is renamed, so its replace rotates the key, and the refresh of `a`
  // after w's batch moves the revision that `w` takes in a param that forces
  // a replace, while `bind` blocks its delete. `x` shares w's batch. The graph
  // does not say which consumer of a batch needed the rotation, so the error
  // names each of them, w's own change among them.
  it("names every consumer of the batch whose rotation changed what the resource reads", async () => {
    const code: CodeResource[] = [
      { id: "t", type: "Token", deps: [] },
      { id: "a", type: "Moving", deps: [key()] },
      {
        id: "w",
        type: "Pinned",
        deps: [key(), { id: "a", key: true, output: "revision" }],
      },
      { id: "x", type: "Consumer", deps: [key(), n("a")] },
      { id: "bind", type: "Binding", deps: [n("w")] },
    ];
    const h = await start({ types, old: code, next: code, forced: ["w"] });

    const { error } = await deployNext(h, "next");

    expect(error?.message).toContain(
      "when deploy rotated a credential for w's own change and the change to x",
    );
    expect(h.world.revokedHeld(code, named(h, error))).toEqual([]);
    h.runtime.close();
  });
});

describe("failures among the consumers of a key that rotates", () => {
  it("rotates nothing after a consumer that would have kept the old key failed, finishes the unrelated work, and converges on the next deploy", async () => {
    const h = await start(fan(8, { labelled: "all", forced: ["c7"] }));
    h.world.failing.add("update c2");

    const { error, calls } = await deployNext(h, "next");

    expect(error?.message).toContain("update c2 failed");
    expect(calls).not.toContain("rotate t");
    // The failed consumer still holds a live key: nothing revoked it.
    expect(h.world.revokedHeld(h.scenario.next, new Set())).toEqual([]);
    // `c7` needs a rotation, so it keeps its old instance.
    expect(calls).not.toContain("create c7");
    // The resources that take no key are updated all the same.
    for (const id of ["free0", "free1", "free2"]) {
      expect(calls).toContain(`update ${id}`);
    }
    checkOutcome(h, error);
    await finish(h);
  });

  it("leaves only the failed consumer on a revoked key, or rotates nothing, when a consumer fails after another consumer's replace needs a rotation", async () => {
    // `c0` is renamed and `c5` fails. Whether the rotation runs depends on
    // which comes first. Either way no other consumer is left on a revoked
    // key, and the next deploy converges.
    const h = await start(fan(8, { labelled: "all", forced: ["c0"] }));
    h.world.failing.add("update c5");

    const { error, calls } = await deployNext(h, "next");

    expect(error?.message).toContain("update c5 failed");
    const skipped = named(h, error);
    expect(skipped.has("c5")).toBe(true);
    checkOutcome(h, error);
    // If a rotation ran, only resources named in the error may be on the
    // revoked key.
    if (calls.includes("rotate t")) {
      for (const problem of h.world.revokedHeld(h.scenario.next, new Set())) {
        expect(skipped.has(problem.split(" ")[0]!)).toBe(true);
      }
    }
    for (const id of ["free0", "free1", "free2"]) {
      expect(calls).toContain(`update ${id}`);
    }
    await finish(h);
  });

  it("rotates for the consumers while a resource that takes no key fails", async () => {
    const h = await start(fan(8, { labelled: "all", forced: ["c7"] }));
    h.world.failing.add("update free1");

    const { error, calls } = await deployNext(h, "next");

    expect(error?.message).toContain("update free1 failed");
    expect(countOf(calls, "rotate t")).toBe(1);
    expect(countOf(calls, "create c7")).toBe(1);
    // The failure skips the cleanup, so c7's retired instance stays until
    // the next deploy. The replacement holds the new key.
    checkOutcome(h, error);
    await finish(h);
  });

  it("fails the create of a replacement that received the new key, leaves the other consumers live, and converges on the next deploy", async () => {
    const h = await start(fan(8, { labelled: [], forced: ["c3"] }));
    h.world.failing.add("create c3");

    const { error } = await deployNext(h, "next");

    expect(error?.message).toContain("create c3 failed");
    checkOutcome(h, error);
    await finish(h);
  });

  it("lets the resources that take no key finish while a consumer's update is slow", async () => {
    const h = await start(fan(4, { labelled: "all", forced: ["c3"] }));
    let release!: () => void;
    h.world.held.set(
      "update c1",
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );

    const deploying = deployNext(h, "next");
    // No barrier across the deploy: the free resources are updated while
    // `c1` waits.
    const deadline = Date.now() + 10_000;
    while (
      !["free0", "free1", "free2"].every((id) =>
        h.world.calls.includes(`update ${id}`),
      ) &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const before = [...h.world.calls];
    release();
    const { error } = await deploying;

    for (const id of ["free0", "free1", "free2"]) {
      expect(before).toContain(`update ${id}`);
    }
    expect(before).not.toContain("update c1");
    expect(error).toBeUndefined();
    checkOutcome(h, error);
    await finish(h);
  });
});

/**
 * The scenarios of the crash tests: several consumers that act in the same
 * deploy, so that siblings are in flight when the process stops.
 */
const crashScenarios: { name: string; scenario: Scenario }[] = [
  {
    name: "label on four, the fifth renamed",
    scenario: fan(5, { labelled: "all", forced: ["c4"] }),
  },
  {
    name: "three of five renamed",
    scenario: fan(5, { forced: ["c1", "c2", "c4"], freeLabelled: false }),
  },
];

/**
 * Deploys the next code of `scenario` in a new process that stops, as a
 * crash does, after the first journal write whose key `crashAt` matches.
 * Every branch of the graph stops with it. Then either delivers the same
 * execution again, or abandons it and deploys a fresh one. Returns the
 * harness, the error of that delivery, and every call since the old deploy.
 */
async function crashOnce(
  scenario: Scenario,
  crashAt: (key: string) => boolean,
  then: "redeliver" | "fresh",
  record?: string[],
) {
  clearHeldCredentials();
  let armed = false;
  const h = await start(scenario, {
    crashAfterStep: {
      test: (key: string) => {
        if (!armed) return false;
        record?.push(normalize(key));
        return crashAt(normalize(key));
      },
    } as unknown as RegExp,
  });
  const all: string[] = [];
  armed = true;
  const first = await deployNext(h, "next");
  armed = false;
  all.push(...first.calls);
  const crashed = String(first.error?.message).includes(
    "simulated process crash",
  );
  if (!crashed) return { h, crashed, error: first.error, all };
  await h.runtime.abandon("next");
  const second = await deployNext(h, then === "redeliver" ? "next" : "fresh");
  all.push(...second.calls);
  return { h, crashed, error: second.error, all };
}

describe("an execution that started before batches", () => {
  // The first delivery runs the chain, as v0.34.0 did, and the process stops
  // after the first rotation. The same execution is then delivered again on
  // this build, which runs the batches: its `obtain` node has other step
  // keys, so durable stops the execution, and a new deploy converges.
  it("stops when delivered again with batches after a stop after the first rotation, and a new deploy converges without creating a resource twice", async () => {
    const scenario = fan(5, {
      forced: ["c1", "c2", "c4"],
      freeLabelled: false,
    });
    let armed = false;
    const h = await start(scenario, {
      crashAfterStep: {
        test: (key: string) => armed && /:rotate$/.test(key),
      } as unknown as RegExp,
    });
    const early = (graphs: ApplyGraph[]) =>
      graphs
        .flatMap(({ nodes }) => nodes)
        .filter(({ kind }) => kind === "early");

    chain.on = true;
    chain.graphs.length = 0;
    armed = true;
    const first = await deployNext(h, "next");
    armed = false;
    chain.on = false;
    expect(String(first.error?.message)).toContain("simulated process crash");
    expect(first.calls.filter((call) => call.startsWith("rotate"))).toEqual([
      "rotate t",
    ]);
    expect(early(chain.graphs)).toEqual([]);

    await h.runtime.abandon("next");
    chain.graphs.length = 0;
    const second = await deployNext(h, "next");

    expect(early(chain.graphs).length).toBeGreaterThan(0);
    expect(second.error?.message).toContain("did not reach recorded step");
    for (const id of scenario.forced) {
      expect(countOf([...first.calls, ...second.calls], `create ${id}`)).toBe(
        1,
      );
    }
    await h.runtime.abandon("next");
    await finish(h);
  });
});

describe.each(crashScenarios)(
  "a process that stops while consumers are in flight: $name",
  ({ scenario }) => {
    // The journal keys of a deploy without a crash, each with a counter of
    // the writes before it, as some keys repeat.
    const points = async () => {
      const keys: string[] = [];
      const { h, crashed } = await crashOnce(
        scenario,
        () => false,
        "redeliver",
        keys,
      );
      expect(crashed).toBe(false);
      h.runtime.close();
      // The keys around the credentials and the operations of the consumers.
      return [
        ...new Set(
          keys.filter((key) =>
            /obtain|refresh|create:remote|update|rotate|cleanup/.test(key),
          ),
        ),
      ];
    };

    it.each(["redeliver", "fresh"] as const)(
      "converges after a stop at each step of the consumers, when the deploy is %s, without creating a resource twice",
      // A deploy for each step key: 3 to 7 s each here, more on CI.
      // `credential-crash.property.test.ts` also stops batched deploys at
      // each step, and has the same tag.
      { tags: ["slow"], timeout: 600_000 },
      async (then) => {
        const keys = await points();
        expect(keys.length).toBeGreaterThan(0);
        const problems: string[] = [];
        for (const crashKey of keys) {
          const { h, crashed, error, all } = await crashOnce(
            scenario,
            (key) => key === crashKey,
            then,
          );
          if (!crashed) {
            problems.push(`${crashKey}: did not crash`);
            h.runtime.close();
            continue;
          }
          const revoked = h.world.revokedHeld(scenario.next, named(h, error));
          if (revoked.length > 0) problems.push(`${crashKey}: ${revoked}`);
          // Each replacement is created once across both deliveries. A
          // lookup finds the one that the stopped process created.
          for (const id of scenario.forced) {
            const creates = countOf(all, `create ${id}`);
            if (creates !== 1)
              problems.push(`${crashKey}: ${creates}x create ${id}`);
          }
          if (
            error &&
            !/no longer reaches its recorded outcome/.test(error.message)
          ) {
            problems.push(`${crashKey}: ${error.message.split("\n")[0]}`);
          }
          await finish(h);
        }
        expect(problems).toEqual([]);
      },
    );

    it("converges after a stop before the create effect of a replacement settles", async () => {
      const forced = scenario.forced.at(-1)!;
      clearHeldCredentials();
      const h = await start(scenario, {
        crashBeforeSettle: `notation:create:next:${forced}:0`,
      });

      const first = await deployNext(h, "next");
      expect(String(first.error?.message)).toContain("simulated process crash");
      await h.runtime.abandon("next");
      const second = await deployNext(h, "next");

      expect(second.error).toBeUndefined();
      checkOutcome(h, second.error);
      // The lookup found the resource that the first delivery created.
      expect(
        countOf([...first.calls, ...second.calls], `create ${forced}`),
      ).toBe(1);
      await finish(h);
    });
  },
);
