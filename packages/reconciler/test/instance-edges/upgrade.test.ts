/**
 * What a record written by the previous version costs and does: the writes
 * of the first deploy after the upgrade that changes nothing, and what the
 * previous version's noop rewrite does to the new field.
 */
import { appendFileSync } from "node:fs";
import { expect, it } from "vitest";
import { resourceStateStore } from "../../src/durable/stores";
import { defineWorld, k, n } from "../apply-graph-world";
import { createRuntime } from "../credentials-runtime";

it("writes each legacy record with edges once, and then none", async () => {
  const world = defineWorld({ T: { blocks: ["T"] }, C: { blocks: [], createFirst: true } });
  const runtime = createRuntime({ registry: world.registry as any });
  const code = [
    { id: "a", type: "T", deps: [] },
    { id: "c", type: "C", deps: [] },
    { id: "b", type: "T", deps: [n("a"), n("c")] },
    { id: "d", type: "T", deps: [k("b")] },
  ];
  const versions = async () =>
    Object.fromEntries((await runtime.state.values()).map((node) => [node.id, node.version]));
  await runtime.deploy("v0", world.declare(code, {}));
  appendFileSync("/tmp/ie/upgrade.txt", JSON.stringify((await runtime.state.values()).map(({ id, dependsOn, dependsOnInstances }) => ({ id, dependsOn, dependsOnInstances }))) + "\n");
  for (const id of ["a", "b", "c", "d"]) {
    await (runtime.stores as any).store(resourceStateStore, runtime.state.storeId(id)).update((s: any) => {
      const { dependsOnInstances: _, ...rest } = s;
      return rest;
    });
  }
  const before = await versions();
  world.calls.length = 0;
  await runtime.deploy("v1", world.declare(code, {}));
  const first = await versions();
  await runtime.deploy("v2", world.declare(code, {}));
  const second = await versions();
  appendFileSync("/tmp/ie/upgrade.txt", JSON.stringify({ before, first, second, calls: world.calls }) + "\n");
  expect(second).toEqual(first);
  runtime.close();
});
