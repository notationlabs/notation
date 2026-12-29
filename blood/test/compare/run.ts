import assert from "node:assert/strict";
import { createPlan } from "../../../packages/reconciler/src/planner";
import type { PlanNode } from "../../../packages/reconciler/src/plan";
import { defineWorld } from "../../../packages/reconciler/test/helpers/fake-cloud";
import { createRuntime } from "../../../packages/reconciler/test/helpers/in-memory-runtime";
import {
  declaration,
  edges,
  type Step,
  type Item,
  types,
  typeOf,
} from "./cases";
import type { Blood } from "./blood";

export type Engine = "blood" | "typescript";
const other = (e: Engine) => (e === "blood" ? "typescript" : "blood");
const paths = (app: Item[]) =>
  Object.fromEntries(app.map((item) => [item.id, item.path]));

function sorted(nodes: PlanNode[]): PlanNode[] {
  return JSON.parse(JSON.stringify(nodes)).sort(
    (a: PlanNode, b: PlanNode) =>
      a.id.localeCompare(b.id) ||
      (a.retiredIndex ?? -1) - (b.retiredIndex ?? -1),
  );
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
  const world = defineWorld(types, {
    before(op) {
      if (op === "read") {
        if (fault === "read" && !fired && ++reads === at) {
          fired = true;
          throw new Error("injected refusal");
        }
        return;
      }
      if (fault === "refuse" && !fired && ++writes === at) {
        fired = true;
        throw new Error("injected refusal");
      }
    },
    after() {
      if (fault === "kill" && !fired && world.calls.length === at) {
        fired = true;
        if (engine === "blood") blood.stop();
        throw runtime.crash();
      }
    },
  });
  const runtime = createRuntime({
    registry: world.registry,
    concurrency: 1,
    driftDetection: true,
    deploymentId: "shop:prod",
  });
  const { state } = runtime;
  let execution = 0;
  let phase = "";
  let index = 0;
  const resources = (app: Item[]) => world.declare(app, paths(app));
  async function plans(app: Item[], replace?: string) {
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
    const native = await blood.run({ runtime, world }, app, true, replace);
    phase = "plans differ";
    const expected = sorted(ts.nodes);
    const actual = sorted(native);
    for (const [i, node] of actual.entries()) {
      const peer = expected[i];
      if (!peer || node.replacedDependency === peer.replacedDependency) {
        continue;
      }
      // A route can block several independent replacements. The schedulers
      // can visit them in different orders (seed 504). Check both reasons.
      const record = await state.get(node.id);
      assert.equal(record?.type, typeOf("route"));
      for (const cause of [node.replacedDependency, peer.replacedDependency]) {
        assert.ok(cause && record?.dependsOn?.includes(cause));
        const root = expected.find(
          (n) => n.id === cause && n.replaceOrder === "delete-first",
        );
        assert.ok(
          root &&
            types.route!.blocks.some((type) => typeOf(type) === root.type),
        );
      }
      if (seed !== undefined) {
        console.log(
          `Seed ${seed}, ${node.id} blocks both replacements. Blood names ${node.replacedDependency}, TypeScript names ${peer.replacedDependency}.`,
        );
      }
      node.replacedDependency = peer.replacedDependency;
    }
    assert.deepEqual(actual, expected);
    return ts.nodes;
  }
  async function deploy(app: Item[], replace?: string, hash?: string) {
    phase = engine + " deploy";
    const id = String(++execution);
    if (engine === "blood") {
      await blood.run({ runtime, world }, app, false, replace, hash);
    } else {
      try {
        const outcome = await runtime.nextProcess(id, resources(app), {
          replace: replace ? [{ id: replace, instanceHash: hash }] : [],
        });
        assert.equal(outcome.status, "completed");
      } finally {
        await runtime.abandon(id);
      }
    }
  }

  async function tracked() {
    phase = engine + " lost instance or edge";
    const records = await state.values();
    for (const [name, item] of world.live) {
      const record = records.find((row) => row.id === item.rid);
      assert.ok(record, "unrecorded " + name);
      const instances = [record, ...(record.retired ?? [])].filter(
        (row) => row.params.name === name,
      );
      assert.equal(instances.length, 1, "records for " + name);
      const instance = instances[0]!;
      const deps = [
        ...(instance.dependsOn ?? []),
        ...(instance === record ? (record.pendingUpdate?.dependsOn ?? []) : []),
      ];
      for (const key of [...item.keys, ...item.links]) {
        const target = world.live.get(key);
        if (target) {
          assert.ok(
            deps.includes(target.rid),
            name + " lost dependency on " + key,
          );
        }
      }
    }
    return records;
  }

  async function settled(app: Item[]) {
    const rows = await tracked();
    phase = engine + " wrong cloud";
    assert.deepEqual(world.mismatches(app, paths(app)), []);
    phase = engine + " wrong records";
    assert.equal(rows.length, app.length);
    for (const item of app) {
      const row = rows.find((r) => r.id === item.id)!;
      const live = world.live.get(String(row.params.name))!;
      const config = declaration(
        item,
        (dep, field) => rows.find((r) => r.id === dep.id)!.output[field],
      );
      const params: Record<string, unknown> = {
        ...config,
        name: row.params.name,
      };
      if (types[item.type]!.createFirst) {
        assert.match(
          String(params.name),
          new RegExp("^shop--prod--" + item.id + "-[0-9a-f]{8}$"),
        );
      } else {
        assert.equal(params.name, item.id);
      }
      assert.equal(live.type, item.type);
      assert.equal(live.value, item.value);
      assert.deepEqual(live.keys, params.keys);
      assert.deepEqual(live.links, params.links);
      assert.equal(row.type, typeOf(item.type));
      assert.deepEqual(row.dependsOn, edges(item));
      assert.deepEqual(row.config, config);
      assert.deepEqual(row.params, params);
      const serial = item.id + "@" + live.serial;
      assert.deepEqual(row.output, {
        ...params,
        serial,
        revision: serial + "." + live.revision,
      });
      assert.ok(
        !row.pendingUpdate &&
          !row.needsRead &&
          !row.retired?.length &&
          row.lastOperation !== "creating",
      );
    }
    const nodes = await plans(app);
    phase = engine + " not settled";
    assert.deepEqual(
      nodes.filter((n) => n.decision !== "noop"),
      [],
    );
  }

  try {
    for (const step of steps) {
      phase = "prepare";
      const { app, drift, replace } = step;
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
      const nodes = await plans(app, replace);
      const hash = nodes.find((n) => n.id === replace)?.instanceHash;
      const previous = replace
        ? (await state.get(replace))!.output.serial
        : undefined;
      world.calls.length = 0;
      fired = false;
      fault = step.fault;
      at = step.at ?? 1;
      reads = writes = 0;
      const restored = new Set<string>();
      let retryStart = 0;
      try {
        await deploy(app, replace, hash);
        phase = "missed fault";
        assert.ok(!fault, "missed " + fault);
      } catch (error) {
        if (
          !fired ||
          !String(error).includes(
            fault === "kill" ? "simulated process crash" : "injected refusal",
          )
        ) {
          throw error;
        }
        fault = undefined;
        const records = await tracked();
        const retry = await plans(app);
        // After a refusal the engine can restore a route against the old
        // target. Replacing that target on retry can require a fresh route
        // or change an immutable input of one of its dependents.
        for (const { id, decision } of retry) {
          const record = records.find((r) => r.id === id);
          if (
            step.fault === "refuse" &&
            decision === "replace" &&
            record?.lastOperation === "create" &&
            !record.needsRead &&
            world.calls.includes("delete " + id) &&
            world.calls.includes("create " + id)
          ) {
            restored.add(id);
          }
        }
        retryStart = world.calls.length;
        if (step.retryWithOther) engine = other(engine);
        await deploy(app);
      }
      phase = engine + " duplicate create";
      const creates = world.calls.filter((call) => call.startsWith("create "));
      for (const id of restored) {
        if (world.calls.slice(retryStart).includes("delete " + id)) {
          creates.splice(creates.indexOf("create " + id), 1);
        }
      }
      assert.equal(
        new Set(creates).size,
        creates.length,
        world.calls.join(", "),
      );
      if (replace) {
        assert.notEqual((await state.get(replace))!.output.serial, previous);
      }
      await settled(app);
      index++;
    }
  } catch (error) {
    blood.stop();
    const line =
      error instanceof Error
        ? error.stack?.match(/run\.ts:\d+/)?.[0]
        : undefined;
    return { index, phase, error, signature: phase + " " + line };
  } finally {
    runtime.close();
  }
}
