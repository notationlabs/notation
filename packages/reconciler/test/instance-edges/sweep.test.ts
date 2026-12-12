/**
 * IE_SEEDS, IE_GRAPHS, IE_OUT. Builds the graph of each random state under
 * each rule, and asks the oracle, on the cloud that the state describes,
 * about each delete-first replace that a rule refuses.
 */
import { appendFileSync } from "node:fs";
import { it } from "vitest";
import { buildApplyGraph, type ApplyGraph } from "../../src/apply-graph";
import {
  ResourceCycleError,
  assertCycleDeletesOrdered,
  orderDeployUnits,
} from "../../src/cycles";
import { instanceExperiment } from "../../src/instances";
import type { ResourceRegistry } from "../../src/resource-registry";
import { defineWorld } from "../apply-graph-world";
import { buildApplyGraph as buildBase } from "./apply-graph-base";
import { surelyReplaced } from "./check";
import { inputFromRecords, unsafeInstanceDeletes, withInstances } from "./cloud";
import { randomScenario, recordsOf, rng } from "./gen";
import { oracle } from "./oracle";

const SEEDS = (process.env.IE_SEEDS ?? "1").split(",").map(Number);
const GRAPHS = Number(process.env.IE_GRAPHS ?? 2000);
const OUT = process.env.IE_OUT ?? "/tmp/ie/sweep.jsonl";
const rules = ["branch", "branch+placeholder", "+skip create-first", "instances", "instances, unknown edges"];

const variants = [
  { name: "retired, no cycle", cycle: false, mutate: 0.5 },
  { name: "retired, cycle", cycle: true, mutate: 0.5 },
];

it("sweeps", () => {
  for (const seed of SEEDS) {
    for (const [v, variant] of variants.entries()) {
      const r = rng(seed * 1000 + v);
      const pickRng = rng(seed * 1000 + v + 500);
      const totals: Record<string, number> = {};
      const bump = (key: string, by = 1) => (totals[key] = (totals[key] ?? 0) + by);
      for (let index = 0; index < GRAPHS; index++) {
        const scenario = randomScenario(r, variant);
        const world = defineWorld(scenario.types);
        const registry = world.registry as ResourceRegistry;
        const resources = world.declare(scenario.next, {});
        const base = recordsOf(scenario, r, true);
        const records = withInstances(base, registry, pickRng);
        let units;
        try {
          units = orderDeployUnits(resources);
          for (const code of [scenario.old, scenario.next])
            for (const unit of orderDeployUnits(world.declare(code, {})))
              assertCycleDeletesOrdered(unit);
        } catch (error) {
          if (!ResourceCycleError.is(error)) throw error;
          continue;
        }
        bump("graphs");
        const replaced = surelyReplaced(scenario);
        const typeOf = new Map(scenario.old.map(({ id, type }) => [id, type]));
        const isDeleteFirst = (id: string) => !scenario.types[typeOf.get(id)!]!.createFirst;
        const asked = new Map<string, string>();
        const ask = (id: string) => {
          if (!asked.has(id)) {
            const input = inputFromRecords(scenario, records, registry);
            const { feasible } = oracle({
              ...input,
              forced: [...new Set([...scenario.forced, id])],
              deleteFirst: [id],
              keepPlaceholder: true,
            }, 300_000);
            asked.set(id, feasible === true ? "order exists" : feasible === false ? "no order" : "unknown");
          }
          return asked.get(id)!;
        };
        const kept: Record<string, unknown> = {};
        for (const rule of rules) {
          instanceExperiment.edges = rule.startsWith("instances") ? "keys" : "record";
          instanceExperiment.skipCreateFirst = rule !== "branch+placeholder";
          instanceExperiment.placeholderRule = true;
          const legacy = rule.endsWith("unknown edges");
          const given = legacy
            ? records.map(({ dependsOnInstances: _, ...node }) => ({ ...node, retired: node.retired?.map(({ dependsOnInstances: _, ...i }) => i) }))
            : records;
          const build = rule === "branch" ? buildBase : buildApplyGraph;
          const started = performance.now();
          const graph = build({ units, records: given as any, registry }) as ApplyGraph;
          bump(`${rule} | ms`, performance.now() - started);
          bump(`${rule} | nodes`, graph.nodes.length);
          const bad = [...graph.unorderable.keys()];
          if (bad.length > 0) bump(`${rule} | graphs with a refusal`);
          for (const id of bad) {
            if (!isDeleteFirst(id)) { bump(`${rule} | refused, create-first type`); continue; }
            const verdict = ask(id);
            const now = replaced.has(id) ? "replaced now" : "not replaced";
            bump(`${rule} | refused, ${now}, ${verdict}`);
            if (verdict === "order exists" && rule.startsWith("instances")) kept[rule] = [...((kept[rule] as any) ?? []), id];
          }
          // The records in code that a replace deletes and creates again.
          let whole = 0;
          for (const node of graph.nodes)
            if (node.kind === "del-for" && !node.retiredOnly && isDeleteFirst(node.replaced!) && replaced.has(node.replaced!) && scenario.next.some(({ id }) => id === node.resourceId)) whole++;
          bump(`${rule} | records in code deleted for a replace`, whole);
          instanceExperiment.edges = "keys";
          const unsafe = unsafeInstanceDeletes(graph, units, records, registry, isDeleteFirst)
            .filter(({ node }) => { const n = graph.nodes.find(({ id }) => id === node)!; return replaced.has(n.replaced ?? n.resourceId); });
          if (unsafe.length > 0) {
            const ids = [...new Set(unsafe.map(({ node }) => { const n = graph.nodes.find(({ id }) => id === node)!; return n.replaced ?? n.resourceId; }))];
            const verdict = ids.map(ask).includes("order exists") ? "order exists" : "no order";
            bump(`${rule} | graphs with an unsafe delete, ${verdict}`);
            if (rule === "instances" && verdict === "order exists") kept.unsafe = unsafe;
          }
        }
        if (Object.keys(kept).length > 0)
          appendFileSync(OUT, JSON.stringify({ seed, variant: variant.name, index, kept, scenario, records }) + "\n");
      }
      appendFileSync(OUT.replace(/\.jsonl$/, ".totals.jsonl"), JSON.stringify({ seed, variant: variant.name, totals }) + "\n");
    }
  }
}, 36_000_000);
