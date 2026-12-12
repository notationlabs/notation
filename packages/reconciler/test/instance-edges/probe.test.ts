/**
 * Deploys the old code, then rounds of failed deploys, and then deploys or
 * destroys until it succeeds, at most four times.
 *
 * IP_SEEDS, IP_COUNT, IP_OUT, IP_LABEL, and:
 * - IP_FAULT: `fail` (the cloud refuses one operation) or `crash` (the
 *   process stops after the cloud did the operation and before state is
 *   written, and another deploy takes over).
 * - IP_ROUNDS: how many failed deploys in a row. Each after the first also
 *   replaces a random 30% of the resources and moves to other code.
 * - IP_EXTRA: `1` to replace a random 30% in the last code too.
 * - IP_STATE: what happens to the records after the failed deploys:
 *   `legacy` drops the instance of every edge, `wrong` points 30% of the
 *   edges that have a choice at another instance, `drift` does that to the
 *   cloud, for links, in place of the records.
 * - IP_END: `deploy` or `destroy`.
 */
import { appendFileSync } from "node:fs";
import { it } from "vitest";
import type { StateNode } from "@notation/state";
import { instanceGraph } from "../../src/instances";
import type { ResourceRegistry } from "../../src/resource-registry";
import { defineWorld, type Op } from "../apply-graph-world";
import { createRuntime } from "../credentials-runtime";
import { resourceStateStore } from "../../src/durable/stores";
import { randomScenario, rng } from "./gen";

const env = process.env;
const SEEDS = (env.IP_SEEDS ?? "1").split(",").map(Number);
const COUNT = Number(env.IP_COUNT ?? 200);
const OUT = env.IP_OUT ?? "/tmp/ie/probe.jsonl";
const LABEL = env.IP_LABEL ?? "?";
const FAULT = env.IP_FAULT ?? "fail";
const ROUNDS = Number(env.IP_ROUNDS ?? 1);
const EXTRA = env.IP_EXTRA === "1";
const STATE = env.IP_STATE ?? "";
const END = env.IP_END ?? "deploy";
const ATTEMPTS = 4;

it("probes", async () => {
  for (const seed of SEEDS) for (const cycle of [false, true]) {
    const r = rng(seed * 10 + Number(cycle));
    const counts: Record<string, number> = {};
    const bump = (k: string, by = 1) => (counts[k] = (counts[k] ?? 0) + by);
    for (let index = 0; index < COUNT; index++) {
      const scenario = randomScenario(r, { cycle, mutate: 0.5 });
      // Drawn up front, so that each rule sees the same scenario.
      const own = rng(seed * 1e6 + index * 2 + Number(cycle));
      const ids = [...new Set([...scenario.old, ...scenario.next].map(({ id }) => id))];
      let armed: RegExp | undefined;
      const world = defineWorld(scenario.types);
      const registry = world.registry as ResourceRegistry;
      const runtime = createRuntime({
        registry,
        driftDetection: STATE === "drift" || FAULT === "crash",
        crashAfterStep: { test: (key: string) => Boolean(armed?.test(key)) } as unknown as RegExp,
      });
      const attempt = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as Error);
      try {
        const paths: Record<string, string> = Object.fromEntries(scenario.forced.map((id) => [id, "/new/"]));
        if (await attempt(runtime.deploy("old", world.declare(scenario.old, {})))) { bump("old refused"); continue; }
        let code = scenario.next;
        let reached = 0;
        for (let round = 0; round < ROUNDS; round++) {
          const rid = ids[Math.floor(own() * ids.length)]!;
          const op = (["create", "update", "delete"] as Op[])[Math.floor(own() * 3)]!;
          if (round > 0) {
            for (const { id } of code) if (own() < 0.3) paths[id] = `/round${round}/`;
            // Alternates between the two versions of the code.
            code = round % 2 ? scenario.old : scenario.next;
          }
          if (FAULT === "fail") world.failing.add(`${op} ${rid}`);
          else armed = new RegExp(`:${rid}(:.*)?:${op}:remote:(effect|attempt):0$`);
          const e = await attempt(runtime.deploy(`next${round}`, world.declare(code, paths)));
          const hit = FAULT === "fail" ? world.failing.size === 0 : e?.message.includes("simulated process crash");
          world.failing.clear();
          armed = undefined;
          if (hit) reached++;
          if (e) await runtime.abandon(`next${round}`);
        }
        code = scenario.next;
        if (reached === 0) { bump("fault not reached"); continue; }
        const records: StateNode[] = await runtime.state.values();
        const graph = instanceGraph(records, registry, new Map());
        if (records.some((n) => n.retired?.length)) bump("states with a retired instance");
        // How often the recorded instance is not the one in the cloud.
        for (const user of graph.all) {
          const node = records.find(({ id }) => id === user.recordId)!;
          const params = (user.generation === "current" ? node : node.retired![user.generation]!).output as any;
          const live = world.live.get(params.name);
          if (!live) continue;
          for (const id of user.edges) {
            const options = graph.byRecord.get(id) ?? [];
            if (options.length < 2) continue;
            const nameAt = (g: number | "current") => ((g === "current" ? records.find((n) => n.id === id)! : records.find((n) => n.id === id)!.retired![g]!).output as any).name;
            const truth = options.filter(({ generation }) => [...live.keys, ...live.links].includes(nameAt(generation)));
            const claimed = options.filter((o) => graph.uses(user, o));
            const recorded = user.instances?.[id];
            bump(`edge: ${!recorded ? "unknown" : truth.some((o) => o.key === recorded) ? "right" : truth.length === 0 ? "recorded, but the cloud has no such edge" : "wrong"}`);
            if (truth.length > 0) bump(`edge candidates ${claimed.length === options.length ? "all" : truth.every((t) => claimed.includes(t)) ? "exact or fewer, with the true one" : "without the true one"}`);
          }
        }
        if (STATE === "drift") {
          for (const item of world.live.values()) {
            item.links = item.links.map((name) => {
              const target = world.live.get(name);
              const others = [...world.live.entries()].filter(([o, x]) => target && o !== name && x.rid === target.rid);
              return others.length > 0 && own() < 0.3 ? others[Math.floor(own() * others.length)]![0] : name;
            });
          }
        } else if (STATE) {
          for (const node of records) {
            const change = (edges: Record<string, string> | undefined) => {
              if (STATE === "legacy" || !edges) return undefined;
              return Object.fromEntries(Object.entries(edges).map(([id, key]) => {
                const others = (graph.byRecord.get(id) ?? []).filter((o) => o.key && o.key !== key);
                if (others.length === 0 || own() >= 0.3) return [id, key];
                bump("edges made wrong");
                return [id, others[Math.floor(own() * others.length)]!.key!];
              }));
            };
            const store = (runtime.stores as any).store(resourceStateStore, runtime.state.storeId(node.id));
            await store.update((current: any) => {
              const strip = (x: any) => { const { dependsOnInstances, ...rest } = x; const to = change(dependsOnInstances); return to ? { ...rest, dependsOnInstances: to } : rest; };
              return current && { ...strip(current), ...(current.retired ? { retired: current.retired.map(strip) } : {}) };
            });
          }
        }
        if (EXTRA) for (const { id } of code) if (own() < 0.3) paths[id] = "/last/";
        world.calls.length = 0;
        const errors: string[] = [];
        for (let n = 0; n < ATTEMPTS; n++) {
          const e = await attempt(END === "destroy" ? runtime.destroy(`end${n}`, world.declare(code, paths)) : runtime.deploy(`end${n}`, world.declare(code, paths)));
          if (!e) break;
          errors.push(e.message);
          await runtime.abandon(`end${n}`);
        }
        const left = END === "destroy" ? [...world.live.values()].map(({ rid }) => `${rid} is left over`) : world.mismatches(code, paths);
        bump("reached");
        bump("deletes", world.calls.filter((c) => c.startsWith("delete ")).length);
        bump("creates", world.calls.filter((c) => c.startsWith("create ")).length);
        if (errors[0]?.includes("cannot order")) bump("first deploy refuses a replace");
        if (errors[0]?.includes("is in use by")) bump("first run refused by the provider");
        const kind = errors.length === ATTEMPTS ? "stuck" : left.length > 0 ? "left over" : `${errors.length} extra runs`;
        bump(kind);
        if (kind !== "0 extra runs") appendFileSync(OUT, JSON.stringify({ label: LABEL, seed, cycle, index, kind, errors, left, scenario, records }) + "\n");
      } finally {
        runtime.close();
      }
    }
    appendFileSync(OUT.replace(/\.jsonl$/, ".totals.jsonl"), JSON.stringify({ label: LABEL, variant: LABEL, seed, cycle, totals: { graphs: COUNT, ...counts } }) + "\n");
  }
}, 36_000_000);
