import { resourceStateStore } from "../src/durable";
import { expect, it } from "vitest";
import {
  ApprovalRequiredError,
  reviewChanges,
  type RunApproval,
} from "../src/approval";
import { defineWorld } from "./helpers/fake-cloud";
import { createRuntime } from "./helpers/in-memory-runtime";
import { randomScenario, rng, MUTATE } from "./helpers/random-scenarios";

function setup(world: ReturnType<typeof defineWorld>, crashAfterStep?: RegExp) {
  const options = {
    registry: world.registry,
    approval: undefined as RunApproval | undefined,
    crashAfterStep,
  };
  const runtime = createRuntime(options);
  function review(
    workflow: "deploy" | "destroy",
    resources: Parameters<typeof runtime.deploy>[1],
  ) {
    return reviewChanges(workflow, {
      resources,
      state: runtime.state,
      app: "shop",
      stage: "prod",
      deploymentId: runtime.state.deploymentId,
      registry: world.registry,
    });
  }
  return { runtime, review, options };
}

it("only deletes reviewed copies in random deploy and destroy graphs", async () => {
  let losses = 0;
  let cascades = 0;
  let retired = 0;
  for (let seed = 0; seed < 40; seed++) {
    const scenario = randomScenario(rng(seed), {
      cycle: false,
      mutate: MUTATE,
    });
    for (const type of Object.values(scenario.types)) type.deletes = "data";
    const world = defineWorld(scenario.types);
    const { runtime, review, options } = setup(world);
    try {
      await runtime.deploy("old", world.declare(scenario.old, {}));
      const paths = Object.fromEntries(
        scenario.forced.map((id) => [id, "/new/"]),
      );
      const next = () => world.declare(scenario.next, paths);
      const { plan, approval } = await review("deploy", next());
      const expected = plan.nodes
        .filter((node) => node.deletes)
        .map((node) => node.id);
      cascades += plan.nodes.filter((node) => node.replacedDependency).length;
      retired += plan.nodes.filter(
        (node) => node.replaceOrder === "create-first",
      ).length;
      world.calls.length = 0;
      if (expected.length) {
        losses++;
        await expect(runtime.deploy("refuse", next())).rejects.toSatisfy(
          ApprovalRequiredError.is,
        );
        expect(world.calls).toEqual([]);
      }
      options.approval = approval;
      await runtime.deploy("approved", next());
      // A possible replace can disappear once deploy knows the output.
      for (const call of world.calls.filter((call) =>
        call.startsWith("delete "),
      )) {
        const index = expected.indexOf(call.slice("delete ".length));
        expect(index, `seed ${seed}: ${call}`).toBeGreaterThanOrEqual(0);
        expected.splice(index, 1);
      }
      expect(world.mismatches(scenario.next, paths)).toEqual([]);
      const destroy = await review("destroy", next());
      world.calls.length = 0;
      await expect(runtime.destroy("wrong", next())).rejects.toSatisfy(
        ApprovalRequiredError.is,
      );
      expect(world.calls).toEqual([]);
      options.approval = destroy.approval;
      await runtime.destroy("destroy", next());
      expect(world.calls.sort()).toEqual(
        destroy.plan.nodes.map(({ id }) => "delete " + id).sort(),
      );
      expect(world.live.size).toBe(0);
    } finally {
      runtime.close();
    }
  }
  expect(losses).toBeGreaterThan(20);
  expect(cascades).toBeGreaterThan(0);
  expect(retired).toBeGreaterThan(0);
}, 60000);

it("includes a possible replacement when an update may change a computed output", async () => {
  const world = defineWorld({
    A: { blocks: [], revision: "moves" },
    B: { blocks: [], deletes: "messages" },
  });
  const { runtime, review, options } = setup(world);
  const code = [
    { id: "source", type: "A", deps: [] },
    { id: "producer", type: "A", deps: [] },
    {
      id: "consumer",
      type: "B",
      deps: [{ id: "producer", key: true, output: "revision" as const }],
    },
  ];
  const next = () =>
    world.declare(
      [
        code[0]!,
        { ...code[1]!, deps: [{ id: "source", key: false }] },
        code[2]!,
      ],
      {},
    );
  try {
    await runtime.deploy("first", world.declare(code, {}));
    world.calls.length = 0;
    const { plan, approval } = await review("deploy", next());
    expect(plan.nodes.find((node) => node.id === "consumer")).toMatchObject({
      decision: "replace",
      deletes: "messages",
      replaceFields: [{ known: false }],
    });
    await expect(runtime.deploy("missing", next())).rejects.toSatisfy(
      ApprovalRequiredError.is,
    );
    expect(world.calls).toEqual([]);
    options.approval = approval;
    await runtime.deploy("approved", next());
    expect(world.calls).toContain("delete consumer");
  } finally {
    runtime.close();
  }
});

it("retains approval of the old copy when a create-first replace resumes during cleanup", async () => {
  const world = defineWorld({
    Q: { blocks: [], deletes: "messages", createFirst: true },
  });
  const { runtime, review, options } = setup(
    world,
    /^notation:retired:q:retired:0:/,
  );
  const code = [{ id: "q", type: "Q", deps: [] }];
  const next = () => world.declare(code, { q: "/new/" });
  try {
    await runtime.deploy("old", world.declare(code, {}));
    world.calls.length = 0;
    options.approval = (await review("deploy", next())).approval;
    await expect(runtime.deploy("new", next())).rejects.toThrow(
      "simulated process crash",
    );
    await runtime.abandon("new");
    await runtime.nextProcess("new", next());
    expect(world.calls).toEqual(["create q", "delete q"]);
    expect(world.live.size).toBe(1);
  } finally {
    runtime.close();
  }
});

it("distinguishes retired copies of the same ID and refuses a stale cleanup", async () => {
  const world = defineWorld({
    Q: { blocks: [], deletes: "messages", createFirst: true },
  });
  const { runtime, review, options } = setup(world);
  const code = [{ id: "q", type: "Q", deps: [] }];
  const declare = (path: string) => world.declare(code, { q: path });
  try {
    await runtime.deploy("initial", declare("/first/"));
    options.approval = "all";
    world.failing.add("delete q");
    await expect(
      runtime.deploy("second", declare("/second/")),
    ).rejects.toThrow();
    const first = await review("deploy", declare("/second/"));
    expect(first.plan.nodes).toContainEqual(
      expect.objectContaining({
        decision: "delete-retired",
        deletes: "messages",
        retiredIndex: 0,
      }),
    );
    const destroy = await review("destroy", declare("/second/"));
    expect(destroy.plan.nodes.map((node) => node.decision)).toEqual([
      "delete-retired",
      "delete-orphan",
    ]);
    options.approval = first.approval;
    await runtime.deploy("cleanup", declare("/second/"));
    options.approval = "all";
    world.failing.add("delete q");
    await expect(runtime.deploy("third", declare("/third/"))).rejects.toThrow();
    const second = await review("deploy", declare("/third/"));
    expect(second.approval).not.toEqual(first.approval);
    world.calls.length = 0;
    options.approval = first.approval;
    await expect(runtime.deploy("stale", declare("/third/"))).rejects.toSatisfy(
      ApprovalRequiredError.is,
    );
    expect(world.calls).toEqual([]);
    options.approval = second.approval;
    await runtime.deploy("approved", declare("/third/"));
    expect(world.calls).toEqual(["delete q"]);
  } finally {
    runtime.close();
  }
});

it("keeps unknown classes and the resources they use out of the destroy approval", async () => {
  const world = defineWorld({
    A: { blocks: [], deletes: "data" },
    B: { blocks: [] },
  });
  const { runtime, review, options } = setup(world);
  const code = [
    { id: "base", type: "A", deps: [] },
    { id: "unknown", type: "B", deps: [{ id: "base", key: true }] },
    { id: "free", type: "A", deps: [] },
  ];
  try {
    await runtime.deploy("old", world.declare(code, {}));
    world.registry.delete("test/apply-graph/B");
    const { plan, approval } = await review("destroy", []);
    expect(
      plan.nodes
        .filter((n) => n.decision === "keep-orphan")
        .map((n) => n.id)
        .sort(),
    ).toEqual(["base", "unknown"]);
    expect(plan.nodes.filter((n) => n.deletes).map((n) => n.id)).toEqual([
      "free",
    ]);
    world.calls.length = 0;
    options.approval = approval;
    await runtime.destroy("approved", []);
    expect(world.calls).toEqual(["delete free"]);
  } finally {
    runtime.close();
  }
});

it("rejects an identical record in a recreated store at the same version", async () => {
  const world = defineWorld({ Q: { blocks: [], deletes: "messages" } });
  const { runtime, review, options } = setup(world);
  const code = [{ id: "q", type: "Q", deps: [] }];
  const declare = () => world.declare(code, {});
  try {
    await runtime.deploy("old", declare());
    options.approval = (await review("destroy", declare())).approval;
    const id = runtime.state.storeId("q");
    const before = await runtime.state.snapshot("q");
    await runtime.stores.deleteStore({ id, definition: resourceStateStore });
    const store = runtime.stores.store(resourceStateStore, id);
    for (let index = 0; index < before.version; index++) {
      await store.update(() => before.state);
    }
    const after = await runtime.state.snapshot("q");
    expect(after.state).toEqual(before.state);
    expect(after.version).toBe(before.version);
    expect(after.instanceId).not.toBe(before.instanceId);
    world.calls.length = 0;
    await expect(runtime.destroy("stale", declare())).rejects.toSatisfy(
      ApprovalRequiredError.is,
    );
    expect(world.calls).toEqual([]);
  } finally {
    runtime.close();
  }
});
