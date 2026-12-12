import { appendFileSync, readFileSync } from "node:fs";
import { it } from "vitest";
import { buildApplyGraph } from "../../src/apply-graph";
import { credentialConsumers } from "../../src/credentials";
import { orderDeployUnits } from "../../src/cycles";
import { defineWorld, deployScenario } from "../apply-graph-world";
const D =
  "/Users/coder/Repos/notation.dev/notation/tmp/plans/reconciler-dag/evidence/placeholder-cascade/";
it.each(["plain", "with-credentials"])("%s", async (name) => {
  const s = JSON.parse(readFileSync(`${D}${name}.json`, "utf8"));
  const w = defineWorld(s.types);
  const resources = w.declare(s.next, {});
  const records = s.old.map(({ id, type, deps }: any) => ({
    version: 1,
    id,
    type: `test/apply-graph/${type}`,
    provider: "test",
    config: {},
    params: {},
    output: {},
    dependsOn: deps.map((d: any) => d.id),
    lastOperation: "create",
    lastOperationAt: "x",
  }));
  const cas = (credentials?: any) =>
    buildApplyGraph({
      units: orderDeployUnits(resources),
      records,
      registry: w.registry as any,
      credentials,
    })
      .nodes.filter((n) => n.kind === "del-for")
      .map((n) => `${n.id} ${Boolean(n.retiredOnly)}`)
      .sort()
      .join(" ");
  const { world, error, paths, runtime } = await deployScenario(s);
  appendFileSync(
    "/tmp/zzprobe.txt",
    [
      name,
      "without chains: " + cas(),
      "with chains: " + cas(credentialConsumers(resources)),
      String(error),
      world.calls.join(),
      JSON.stringify(world.mismatches(s.next, paths)),
    ].join("\n  ") + "\n",
  );
  runtime.close();
});
