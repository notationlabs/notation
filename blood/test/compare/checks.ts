import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import type { ReconcilerEvent } from "../../../packages/reconciler/src/events";
import type { PlanNode } from "../../../packages/reconciler/src/plan";
import { hideSensitive } from "../../../packages/reconciler/test/helpers/resources";
import type { createRuntime } from "../../../packages/reconciler/test/helpers/in-memory-runtime";
import type { defineWorld } from "../../../packages/reconciler/test/helpers/fake-cloud";
import {
  declaration,
  edges,
  type Item,
  type Step,
  types,
  typeOf,
} from "./cases";

type State = ReturnType<typeof createRuntime>["state"];
type Records = Awaited<ReturnType<State["values"]>>;
type World = ReturnType<typeof defineWorld>;

function sorted(nodes: PlanNode[]): PlanNode[] {
  return JSON.parse(JSON.stringify(nodes)).sort(
    (a: PlanNode, b: PlanNode) =>
      a.id.localeCompare(b.id) ||
      (a.retiredIndex ?? -1) - (b.retiredIndex ?? -1),
  );
}

export async function checkPlans(
  state: State,
  ts: PlanNode[],
  native: PlanNode[],
  seed?: number,
) {
  const expected = sorted(ts);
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
      if (cause === undefined) {
        // A route moving away can be replaced on its own before the old
        // target is deleted, or deleted for that target (seed 639).
        const target = node.replacedDependency ?? peer.replacedDependency;
        assert.ok(target && !node.dependsOn.includes(target));
        assert.equal(node.decision, "replace");
        assert.equal(node.replaceOrder, "delete-first");
        assert.ok(node.replaceFields?.some((field) => field.known));
        continue;
      }
      assert.ok(record?.dependsOn?.includes(cause));
      const root = expected.find(
        (n) => n.id === cause && n.replaceOrder === "delete-first",
      );
      assert.ok(
        root && types.route!.blocks.some((type) => typeOf(type) === root.type),
      );
    }
    if (seed !== undefined) {
      console.log(
        `Seed ${seed}, ${node.id} replacement. Blood cites ${node.replacedDependency ?? "its own changes"}, TypeScript cites ${peer.replacedDependency ?? "its own changes"}.`,
      );
    }
    delete node.replacedDependency;
    delete peer.replacedDependency;
  }
  assert.deepEqual(actual, expected);
}

export function checkTracked(
  records: Records,
  world: World,
  untracked?: string,
) {
  const pending = new Set<string>();
  for (const [name, item] of world.live) {
    if (name === untracked) {
      for (const record of records) {
        for (const row of [record, ...(record.retired ?? [])]) {
          assert.notEqual(row.output.name, name);
          assert.notEqual(row.params.name, name);
        }
      }
      continue;
    }
    const record = records.find((row) => row.id === item.rid);
    assert.ok(record, "unrecorded " + name);
    const instances = [record, ...(record.retired ?? [])].filter(
      (row) => (row.params.name ?? row.output.name) === name,
    );
    if (!instances.length && types[item.type]!.assigned) {
      assert.equal(record.lastOperation, "creating");
      assert.equal(record.output.name, undefined);
      assert.equal(record.params.rid, item.rid);
      assert.ok(
        !pending.has(item.rid),
        "multiple unfinished creates of " + item.rid,
      );
      pending.add(item.rid);
      instances.push(record);
    }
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
}

/** TypeScript gives an unused param that collects values `undefined`. */
const defined = (values: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  );

export function checkRecords(rows: Records, app: Item[], world: World) {
  assert.equal(rows.length, app.length);
  for (const item of app) {
    const row = rows.find((r) => r.id === item.id)!;
    const live = world.live.get(String(row.output.name))!;
    const config = declaration(
      item,
      (dep, field) => rows.find((r) => r.id === dep.id)!.output[field],
    );
    const params: Record<string, unknown> = {
      ...config,
      ...(types[item.type]!.assigned ? {} : { name: row.params.name }),
    };
    if (types[item.type]!.createFirst) {
      assert.match(
        String(params.name),
        new RegExp("^shop--prod--" + item.id + "-[0-9a-f]{8}$"),
      );
    } else if (types[item.type]!.assigned) {
      assert.equal(row.output.name, "assigned-" + live.serial);
    } else {
      assert.equal(params.name, item.id);
    }
    assert.equal(live.type, item.type);
    assert.equal(live.value, item.value);
    assert.deepEqual(live.keys, params.keys);
    assert.deepEqual(live.links, params.links);
    assert.equal(row.type, typeOf(item.type));
    assert.equal(row.group, null);
    assert.ok(
      row.provider === "test" || row.provider === "@notation/test/resources",
    );
    assert.deepEqual(row.dependsOn, edges(item));
    const subject = {
      qualifiedId: item.id,
      schema: world.registry.get(typeOf(item.type))!.schema,
    };
    const hidden = hideSensitive(subject, params);
    assert.deepEqual(row.config, hideSensitive(subject, config));
    assert.deepEqual(defined(row.params), hidden);
    const serial = item.id + "@" + live.serial;
    assert.deepEqual(defined(row.output), {
      ...hidden,
      name: row.output.name,
      serial,
      revision: serial + "." + live.revision,
    });
    assert.ok(
      !row.pendingDelete &&
        !row.pendingUpdate &&
        !row.needsRead &&
        !row.retired?.length &&
        row.lastOperation !== "creating",
    );
  }
}

// Only the test provider can name this instance. A replacement may also
// have a retired predecessor, whose key the engine knows and must delete.
export function lostKey(records: Records, world: World, id: string) {
  const row = records.find((r) => r.id === id)!;
  assert.equal(row.lastOperation, "creating");
  assert.equal(row.output.name, undefined);
  const matches = [...world.live].filter(
    ([key, item]) =>
      item.rid === id && !row.retired?.some((old) => old.output.name === key),
  );
  assert.equal(matches.length, 1);
  return matches[0]![0];
}

export function checkNotice(
  events: ReconcilerEvent[],
  id: string | undefined,
  app: Item[],
) {
  const notices: string[] = [];
  for (const e of events) {
    if (e.event === "reconciler.create.repeated") {
      assert.equal(e.level, "warn");
      notices.push("repeat " + e.resourceId);
    }
    if (
      e.event === "reconciler.operation.lifecycle" &&
      e.reason === "key-unknown"
    ) {
      assert.equal(e.operation, "delete");
      assert.equal(e.status, "skip");
      notices.push("skip " + e.resourceId);
    }
  }
  const repeated = app.some((r) => r.id === id);
  assert.deepEqual(notices, id ? [(repeated ? "repeat " : "skip ") + id] : []);
}

export type Interruption = {
  records: Records;
  live: World["live"];
  retry: PlanNode[];
  start: number;
  lost?: string;
};

export function checkCreates(world: World, step: Step, stop?: Interruption) {
  const calls = world.calls;
  const seen = new Map<string, number>();
  for (const [i, call] of calls.entries()) {
    if (!call.startsWith("create ")) continue;
    const id = call.slice("create ".length);
    const previous = seen.get(id);
    if (previous !== undefined) {
      assert.ok(
        stop && i >= stop.start && previous < stop.start,
        calls.join(", "),
      );
      assert.ok(justifiedReplacement(world, step, stop, id), calls.join(", "));
    }
    seen.set(id, i);
  }
}

function justifiedReplacement(
  world: World,
  step: Step,
  stop: Interruption,
  id: string,
) {
  const { start, records, live, retry, lost } = stop;
  if (lost === id) {
    return !step.retryApp || step.retryApp.some((r) => r.id === id);
  }
  if (!world.calls.slice(start).includes("delete " + id)) return false;
  // Reverting a change to an immutable input can require replacing the
  // instance that the interrupted deploy just made.
  if (step.retryApp) {
    const first = [...live.values()].findLast((r) => r.rid === id);
    const next = [...world.live.values()].find((r) => r.rid === id);
    if (
      first &&
      next &&
      (first.path !== next.path ||
        !isDeepStrictEqual(first.keys, next.keys) ||
        !isDeepStrictEqual(first.outputKeys, next.outputKeys))
    ) {
      return true;
    }
    // That replacement also deletes what blocks the delete.
    const uses = first && [...first.keys, ...first.links];
    if (
      [...live].some(
        ([name, target]) =>
          uses?.includes(name) &&
          types[first!.type]!.blocks.includes(target.type) &&
          justifiedReplacement(world, step, stop, target.rid),
      )
    ) {
      return true;
    }
  }
  // After a refusal, deploy can restore a route against the old target.
  // Replacing that target on retry can force another replacement.
  const record = records.find((r) => r.id === id);
  return (
    step.fault === "refuse" &&
    record?.lastOperation === "create" &&
    !record.needsRead &&
    world.calls.slice(0, start).includes("delete " + id) &&
    retry.some((n) => n.id === id && n.decision === "replace")
  );
}
