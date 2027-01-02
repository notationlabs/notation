import assert from "node:assert/strict";
import { ResourceCreationUnknownError } from "../../../packages/resource/src/resource-operation";
import { revealSensitive } from "../../../packages/reconciler/test/helpers/resources";
import { clearHeldCredentials } from "../../../packages/reconciler/src/credentials";
import { resourceStateStore } from "../../../packages/reconciler/src/durable/stores";
import { createPlan } from "../../../packages/reconciler/src/planner";
import { defineWorld } from "../../../packages/reconciler/test/helpers/fake-cloud";
import { createRuntime } from "../../../packages/reconciler/test/helpers/in-memory-runtime";
import { type Step, type Item, types } from "./cases";
import {
  checkPlans,
  checkTracked,
  checkRecords,
  checkCreates,
  checkNotice,
  lostKey,
  type Interruption,
} from "./checks";
import type { Blood } from "./blood";

export type Engine = "blood" | "typescript";
const other = (e: Engine) => (e === "blood" ? "typescript" : "blood");
const paths = (app: Item[]) =>
  Object.fromEntries(app.map((item) => [item.id, item.path]));

// Hold each independent call until all its peers enter the provider.
// If an engine serializes them, fail the seed instead of hanging the run.
function rendezvous(app: Item[], cut: number) {
  const waiting = new Set(app.map((r) => r.id));
  const ready = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<Error>();
  const held = new Set(app.slice(cut).map((item) => item.id));
  let timer: NodeJS.Timeout;
  return {
    async enter(id: string) {
      timer ??= setTimeout(() => {
        const error = new Error("Calls did not overlap or reach the cut");
        ready.reject(error);
        stopped.resolve(error);
      }, 10_000);
      if (waiting.size && !waiting.delete(id)) {
        clearTimeout(timer);
        ready.reject(new Error("Unexpected early call to " + id));
      }
      if (!waiting.size) {
        if (!held.size) clearTimeout(timer);
        ready.resolve();
      }
      await ready.promise;
      // These calls reached the provider but did not mutate the cloud.
      if (held.has(id)) throw await stopped.promise;
    },
    stop(error: Error) {
      clearTimeout(timer);
      stopped.resolve(error);
    },
  };
}

export async function run(
  blood: Blood,
  steps: Step[],
  first: Engine,
  seed?: number,
) {
  let engine = first;
  let fault: Step["fault"];
  let fired = false;
  let at = 1;
  let reads = 0;
  let writes = 0;
  let gate: ReturnType<typeof rendezvous> | undefined;
  let readGate: ReturnType<typeof rendezvous> | undefined;
  let untracked: string | undefined;
  let refused: string | undefined;
  const world = defineWorld(types, {
    async before(op, id) {
      if (op === "read") {
        if (readGate) await readGate.enter(id);
        if (fault === "read" && !fired && ++reads === at) {
          fired = true;
          throw new Error("injected refusal");
        }
        return;
      }
      if (gate) await gate.enter(id);
      if (
        fault === "refuse" &&
        !fired &&
        (gate ? id === refused : ++writes === at)
      ) {
        fired = true;
        throw new Error("injected refusal");
      }
    },
    after(op) {
      if (fault === "lost" && op === "create" && !fired) {
        fired = true;
        throw new ResourceCreationUnknownError("lost create reply");
      }
      if (fault === "lost delete" && op === "delete" && !fired) {
        fired = true;
        throw new Error("lost delete reply");
      }
      if (fault === "kill" && !fired && world.calls.length === at) {
        fired = true;
        if (engine === "blood") blood.stop();
        const crash = runtime.crash();
        gate?.stop(crash);
        throw crash;
      }
    },
  });
  const options = {
    registry: world.registry,
    concurrency: 1,
    driftDetection: true,
    deploymentId: "shop:prod",
  };
  const runtime = createRuntime(options);
  const { state } = runtime;
  let execution = 0;
  let phase = "";
  let index = 0;
  const resources = (app: Item[]) => world.declare(app, paths(app));

  async function plans(app: Item[], replace?: string, overlap = false) {
    const writesBefore = world.calls.length;
    clearHeldCredentials();
    phase = "typescript plan";
    const ts = await createPlan({
      app: "shop",
      stage: "prod",
      deploymentId: state.deploymentId,
      registry: world.registry,
      resources: resources(app),
      state,
      driftDetection: true,
      overrides: { replace: replace ? [{ id: replace }] : [] },
    });
    phase = "blood plan";
    const roots = app.filter((r) => !r.deps.length);
    if (overlap) {
      assert.ok(roots.length >= 2 && roots.length <= 3);
      world.load.peakInFlight = 0;
      readGate = rendezvous(roots, roots.length);
    }
    const native = await blood.run(
      { runtime, world },
      app,
      true,
      replace,
      undefined,
      3,
      overlap,
    );
    if (overlap) {
      readGate = undefined;
      assert.equal(world.load.peakInFlight, roots.length);
    }
    assert.equal(world.calls.length, writesBefore, "plan changed the cloud");
    phase = "plans differ";
    await checkPlans(state, ts.nodes, native, seed);
    return ts.nodes;
  }

  async function deploy(app: Item[], replace?: string, hash?: string) {
    phase = engine + " deploy";
    const id = String(++execution);
    if (engine === "blood") {
      await blood.run(
        { runtime, world },
        app,
        false,
        replace,
        hash,
        options.concurrency,
      );
    } else {
      try {
        const overrides = {
          replace: replace ? [{ id: replace, instanceHash: hash }] : [],
        };
        let outcome = await runtime.nextProcess(id, resources(app), overrides);
        if (fault === "lost" && outcome.status === "suspended") {
          runtime.advance(1000);
          outcome = await runtime.deploy(id, resources(app), overrides);
        }
        assert.equal(outcome.status, "completed");
      } finally {
        await runtime.abandon(id);
      }
    }
  }

  async function tracked() {
    phase = engine + " lost instance or edge";
    const records = await state.values();
    if (untracked) assert.equal(world.live.get(untracked)?.type, "opaque");
    checkTracked(records, world, untracked);
    return records;
  }

  async function settled(app: Item[]) {
    const rows = await tracked();
    phase = engine + " wrong cloud";
    assert.deepEqual(world.mismatches(app, paths(app), untracked), []);
    phase = engine + " wrong records";
    checkRecords(rows, app, world);
    const nodes = await plans(app);
    phase = engine + " not settled";
    assert.deepEqual(
      nodes.filter((n) => n.decision !== "noop"),
      [],
    );
  }

  async function apply(step: Step) {
    phase = "prepare";
    const { drift, replace } = step;
    let { app } = step;
    if (step.legacy) {
      for (const record of await state.values()) {
        await runtime.stores
          .store(resourceStateStore, state.storeId(record.id))
          .update(() => revealSensitive(record));
      }
    }
    if (step.switch) engine = other(engine);
    if (drift) {
      const key = (await state.get(drift.id))?.params.name as string;
      assert.ok(world.live.has(key), "missing drift target");
      if (drift.change === "delete") {
        world.live.delete(key);
      } else if (drift.change === "edit") {
        world.live.get(key)!.value = "changed";
      } else {
        world.live.get(key)!.path = "/changed";
      }
    }
    if (replace) {
      assert.ok(await state.get(replace), "missing replacement target");
    }
    const nodes = await plans(app, replace, step.parallelReads);
    const hash = nodes.find((n) => n.id === replace)?.instanceHash;
    const previous = replace
      ? (await state.get(replace))!.output.serial
      : undefined;
    world.calls.length = 0;
    fired = false;
    fault = step.fault;
    at = step.at ?? 1;
    reads = writes = 0;
    options.concurrency = step.parallelReads ? 3 : 1;
    if (step.parallel) {
      assert.ok(app.length >= 2 && app.length <= 3 && app[at - 1]);
      options.concurrency = app.length;
      refused = app[at - 1]!.id;
      world.load.peakInFlight = 0;
      gate = rendezvous(app, fault === "kill" ? at : app.length);
    }
    // The deploy finds out what happened, and finishes.
    const recovers = fault === "lost" && app[0]?.type === "found";
    let stop: Interruption | undefined;
    const start = runtime.events.length;
    try {
      await deploy(app, replace, hash);
      phase = "missed fault";
      if (recovers) {
        assert.ok(fired);
        fault = undefined;
      }
      assert.ok(!fault, "missed " + fault);
    } catch (error) {
      if (
        !fired ||
        recovers ||
        !String(error).includes(
          fault === "kill"
            ? "simulated process crash"
            : fault === "lost"
              ? "lost create reply"
              : fault === "lost delete"
                ? "lost delete reply"
                : "injected refusal",
        )
      ) {
        throw error;
      }
      if (gate) {
        phase = engine + " concurrent writes";
        assert.equal(world.load.peakInFlight, app.length);
        assert.equal(
          world.calls.length,
          fault === "kill" ? at : app.length - 1,
        );
        gate = undefined;
        options.concurrency = 1;
      }
      fault = undefined;
      const records = await tracked();
      const lost = app.find((r) => r.type === "opaque")?.id;
      if (lost) untracked = lostKey(records, world, lost);
      app = step.retryApp ?? app;
      const retry = await plans(app);
      stop = {
        records,
        retry,
        start: world.calls.length,
        live: new Map(world.live),
        lost,
      };
      if (step.retryWithOther) engine = other(engine);
      await deploy(app);
    }
    phase = engine + " wrong lost ID notice";
    checkNotice(runtime.events.slice(start), stop?.lost, app);
    if (nodes.every((n) => n.decision === "noop")) {
      phase = engine + " changed an unchanged deployment";
      assert.deepEqual(world.calls, []);
    }
    phase = engine + " duplicate create";
    checkCreates(world, step, stop);
    if (replace) {
      assert.notEqual((await state.get(replace))!.output.serial, previous);
    }
    await settled(app);
  }

  try {
    for (const step of steps) {
      await apply(step);
      index++;
    }
  } catch (error) {
    blood.stop();
    const line =
      error instanceof Error
        ? error.stack?.match(/(?:run|checks)\.ts:\d+/)?.[0]
        : undefined;
    return { index, phase, error, signature: phase + " " + line };
  } finally {
    runtime.close();
  }
}
