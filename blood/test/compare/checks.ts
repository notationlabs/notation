import assert from "node:assert/strict";
import type { PlanNode } from "../../../packages/reconciler/src/plan";
import type { createRuntime } from "../../../packages/reconciler/test/helpers/in-memory-runtime";
import type { defineWorld } from "../../../packages/reconciler/test/helpers/fake-cloud";
import { declaration, edges, type Item, types, typeOf } from "./cases";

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
      assert.ok(cause && record?.dependsOn?.includes(cause));
      const root = expected.find(
        (n) => n.id === cause && n.replaceOrder === "delete-first",
      );
      assert.ok(
        root && types.route!.blocks.some((type) => typeOf(type) === root.type),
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
}

export function checkTracked(records: Records, world: World) {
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
}

export function checkRecords(rows: Records, app: Item[], world: World) {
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
    assert.equal(row.group, null);
    assert.ok(
      row.provider === "test" || row.provider === "@notation/test/resources",
    );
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
}
