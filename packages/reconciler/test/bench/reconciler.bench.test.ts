/**
 * Measures the apply graph and the deploy of the fixtures in `fixtures.ts`.
 * `pok bench` runs this file once per fixture and run, each in a process of
 * its own, and summarizes the results. For each fixture, it builds the graph
 * of the next deploy `BENCH_REPEATS` times after the first build, and then
 * deploys it once, and once more to check that the second deploy makes no
 * call.
 *
 * `BENCH_FIXTURE` selects a fixture by its name, and `BENCH_OUT` names a
 * file to which each fixture appends one line of JSON. Without them, every
 * fixture runs and prints its line.
 */
import { appendFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { buildApplyGraph } from "../../src/apply-graph";
import {
  clearHeldCredentials,
  credentialConsumers,
} from "../../src/credentials";
import { orderDeployUnits } from "../../src/cycles";
import type { ResourceRegistry } from "../../src/resource-registry";
import { defineWorld } from "../helpers/fake-cloud";
import { createRuntime } from "../helpers/in-memory-runtime";
import { fixtures, type Fixture } from "./fixtures";

const REPEATS = Number(process.env.BENCH_REPEATS ?? 5);
const selected = process.env.BENCH_FIXTURE;

async function measure(fixture: Fixture) {
  const { scenario } = fixture;
  const world = defineWorld(scenario.types);
  const runtime = createRuntime({
    registry: world.registry,
    concurrency: fixture.concurrency,
  });
  const paths = Object.fromEntries(scenario.forced.map((id) => [id, "/new/"]));
  await runtime.deploy("old", world.declare(scenario.old, {}));
  for (const [index, { code, failing }] of (fixture.between ?? []).entries()) {
    world.failing.add(failing);
    await runtime
      .deploy(`between-${index}`, world.declare(code, {}))
      .catch(() => undefined);
    await runtime.abandon(`between-${index}`);
  }

  // The graph of the next deploy, from the records as they are now.
  const records = await runtime.state.values();
  const resources = world.declare(scenario.next, paths);
  const build = () => {
    const stats = { graphs: 0 };
    const started = performance.now();
    const graph = buildApplyGraph({
      units: orderDeployUnits(resources),
      records,
      registry: world.registry as ResourceRegistry,
      credentials: credentialConsumers(resources),
      stats,
    });
    return { graph, ms: performance.now() - started, graphs: stats.graphs };
  };
  const first = build();
  const repeats = Array.from({ length: REPEATS }, () => build().ms);
  const { graph } = first;

  // The deploy of the next code.
  world.calls.length = 0;
  world.load.latency = fixture.latency ?? 0;
  world.load.peakInFlight = 0;
  if (fixture.nextProcess) clearHeldCredentials();
  const steps = runtime.rows("step_responses");
  const storeWrites = runtime.rows("store_applied_steps");
  // The longest time that a timer every 5 ms waited past its due time,
  // such as while the graph is built. The lease is renewed by a timer too.
  let tick = performance.now();
  let eventLoopMaxMs = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    eventLoopMaxMs = Math.max(eventLoopMaxMs, now - tick - 5);
    tick = now;
  }, 5);
  // The time at which each resource first completed an operation.
  const completed = new Map<string, number>();
  const push = runtime.events.push.bind(runtime.events);
  runtime.events.push = (...events) => {
    for (const event of events) {
      if (
        event.event === "reconciler.operation.lifecycle" &&
        event.status === "success" &&
        !completed.has(event.resourceId)
      ) {
        completed.set(event.resourceId, performance.now());
      }
    }
    return push(...events);
  };
  const started = performance.now();
  const error = await runtime
    .deploy("next", world.declare(scenario.next, paths))
    .then(() => undefined)
    .catch((error: unknown) => error as Error);
  const deployMs = performance.now() - started;
  clearInterval(timer);
  const calls = [...world.calls];
  const firstUnrelated = Math.min(
    ...(fixture.unrelated ?? []).map(
      (id) => (completed.get(id) ?? Infinity) - started,
    ),
  );
  const mismatches = world.mismatches(scenario.next, paths);

  // A deploy of the same code again, which must make no call once the
  // first has converged.
  world.load.latency = 0;
  world.calls.length = 0;
  await runtime.abandon("next");
  const again = await runtime
    .deploy("again", world.declare(scenario.next, paths))
    .then(() => undefined)
    .catch((error: unknown) => error as Error);
  const result = {
    fixture: fixture.name,
    graph: {
      firstMs: first.ms,
      repeatMs: repeats,
      graphs: first.graphs,
      nodes: graph.nodes.length,
      edges: graph.nodes.reduce((sum, node) => sum + node.after.length, 0),
      refused: [...graph.unorderable.keys()].sort(),
    },
    deploy: {
      ms: deployMs,
      failed: error ? error.message.slice(0, 200) : undefined,
      calls: calls.length,
      mutations: calls.filter((call) => !call.startsWith("load ")).length,
      rotations: calls.filter((call) => call.startsWith("rotate ")).length,
      deletes: calls.filter((call) => call.startsWith("delete ")).length,
      peakInFlight: world.load.peakInFlight,
      firstUnrelatedMs: Number.isFinite(firstUnrelated)
        ? firstUnrelated
        : undefined,
      steps: runtime.rows("step_responses") - steps,
      storeWrites: runtime.rows("store_applied_steps") - storeWrites,
      eventLoopMaxMs,
      mismatches: mismatches.length,
    },
    again: {
      failed: again ? again.message.slice(0, 200) : undefined,
      calls: world.calls.length,
      mismatches: world.mismatches(scenario.next, paths).length,
    },
    expectedRefused: fixture.refuses ?? [],
    maxRssMb: process.resourceUsage().maxRSS / 1024,
  };
  runtime.close();
  return result;
}

describe("reconciler benchmark", { tags: ["bench"] }, () => {
  const chosen = fixtures.filter(
    (fixture) => !selected || fixture.name === selected,
  );
  it.each(chosen.map((fixture) => [fixture.name, fixture] as const))(
    "%s",
    async (_name, fixture) => {
      const result = await measure(fixture);
      const line = JSON.stringify(result);
      if (process.env.BENCH_OUT)
        appendFileSync(process.env.BENCH_OUT, `${line}\n`);
      else console.log(line);
      expect(result.graph.nodes).toBeGreaterThan(0);
    },
    600_000,
  );
  it("selects a fixture", () => {
    expect(chosen.length).toBeGreaterThan(0);
  });
});
