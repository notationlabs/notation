import { appendFileSync } from "node:fs";
import { it } from "vitest";
import { buildApplyGraph } from "../../src/apply-graph";
import { assertCycleDeletesOrdered, orderDeployUnits } from "../../src/cycles";
import { defineWorld } from "../apply-graph-world";
import { createRuntime } from "../credentials-runtime";
import { surelyReplaced, unsafeDeletes } from "./check";
import { inputFromScenario, oracle } from "./oracle";
import { randomScenario, rng } from "./gen";
const OUT = process.env.ZZ_OUT!,
  N = Number(process.env.ZZ_N ?? 20000),
  SEED = Number(process.env.ZZ_SEED ?? 1);
const yOf = (node: string) =>
  decodeURIComponent(
    node.startsWith("replace-delete:")
      ? node.split(":")[1]!
      : node.split(":")[2]!,
  );
it("sweeps", async () => {
  const r = rng(SEED);
  const c: Record<string, number> = {};
  const bump = (k: string) => (c[k] = (c[k] ?? 0) + 1);
  for (let i = 0; i < N; i++) {
    const s = randomScenario(r, { cycle: r() < 0.5, mutate: 0.6 });
    const w = defineWorld(s.types);
    const res = w.declare(s.next, {});
    let units, oldUnits;
    try {
      units = orderDeployUnits(res);
      oldUnits = orderDeployUnits(w.declare(s.old, {}));
      for (const u of [...units, ...oldUnits]) assertCycleDeletesOrdered(u);
    } catch {
      bump("cycle refused");
      continue;
    }
    if (!units.some((u) => u.placeholders.length)) {
      bump("no cycle");
      continue;
    }
    bump("graphs");
    const joined = units.some(
      (u) =>
        u.placeholders.length &&
        u.members.some(
          (m) =>
            !oldUnits.some(
              (o) =>
                o.placeholders.length && o.members.some((x) => x.id === m.id),
            ) && s.old.some((x) => x.id === m.id),
        ),
    );
    if (joined) bump("graphs where a resource joins a cycle");
    const records = s.old.map(({ id, type, deps }) => ({
      version: 1,
      id,
      type: `test/apply-graph/${type}`,
      provider: "test",
      config: {},
      params: {},
      output: {},
      dependsOn: deps.map((d) => d.id),
      lastOperation: "create",
      lastOperationAt: "x",
    })) as any;
    const sure = surelyReplaced(s);
    const row: any = {
      i,
      joined,
      s,
      ph: units.flatMap((u) => u.placeholders.map((p) => p.id)),
      cyc: units
        .filter((u) => u.placeholders.length)
        .map((u) => u.members.map((m) => m.id)),
    };
    let hit = false;
    for (const rule of ["old", "new", "exempt"]) {
      process.env.OLD_RULE = rule === "old" ? "1" : "";
      process.env.EXEMPT = rule === "exempt" ? "1" : "";
      let g;
      try {
        g = buildApplyGraph({ units, records, registry: w.registry as any });
      } catch (e) {
        bump(`${rule} whole deploy refused`);
        hit = true;
        row[rule] = String(e);
        continue;
      }
      const refusedY = [...g.unorderable.keys()];
      const unsafe = unsafeDeletes(g, units, records, w.registry as any).filter(
        ({ node }) => {
          const y = yOf(node);
          return (
            !g.unorderable.has(y) &&
            !s.types[s.old.find((x) => x.id === y)!.type]!.createFirst
          );
        },
      );
      const j = joined ? "joined" : "not joined";
      if (refusedY.length) {
        bump(`${rule} refused graph, ${j}`);
        hit = true;
      }
      const sr = refusedY.filter(
        (y) =>
          sure.has(y) &&
          !s.types[s.old.find((x) => x.id === y)!.type]!.createFirst,
      );
      if (sr.length) bump(`${rule} refused a sure replace, ${j}`);
      const us = unsafe.filter(({ node }) => sure.has(yOf(node)));
      if (unsafe.length) {
        bump(`${rule} unsafe graph, ${j}`);
        hit = true;
      }
      if (us.length) bump(`${rule} unsafe sure replace, ${j}`);
      row[rule] = { refusedY, sr, unsafe, us };
    }
    if (!hit) continue;
    for (const keep of [true, false]) {
      const o = oracle(
        { ...inputFromScenario(s), keepPlaceholder: keep },
        300_000,
      );
      row[keep ? "keep" : "update"] = {
        f: o.feasible,
        order: (o as any).order,
      };
    }
    for (const rule of ["old", "new", "exempt"]) {
      process.env.OLD_RULE = rule === "old" ? "1" : "";
      process.env.EXEMPT = rule === "exempt" ? "1" : "";
      const world = defineWorld(s.types);
      const rt = createRuntime({ registry: world.registry });
      const paths = Object.fromEntries(s.forced.map((id) => [id, "/new/"]));
      await rt.deploy("old", world.declare(s.old, {}));
      const before = [...world.calls];
      world.calls.length = 0;
      void before;
      let first = "";
      let outcome = "stuck after 4";
      const errors: string[] = [];
      for (let k = 0; k < 4; k++) {
        const e = await rt.deploy(`n${k}`, world.declare(s.next, paths)).then(
          () => undefined,
          (e: Error) => e,
        );
        if (k === 0) first = world.calls.join(",");
        if (!e) {
          outcome = world.mismatches(s.next, paths).length
            ? "left over"
            : k
              ? "ok after retries"
              : "ok";
          break;
        }
        errors.push(e.message);
        await rt.abandon(`n${k}`);
      }
      rt.close();
      row[`deploy ${rule}`] = { outcome, first, errors: errors.slice(0, 1) };
    }
    bump(
      `deploy old: ${row["deploy old"].outcome} | new: ${row["deploy new"].outcome} | exempt: ${row["deploy exempt"].outcome} | order with placeholder kept: ${row.keep.f}, updated: ${row.update.f}`,
    );
    appendFileSync(OUT, JSON.stringify(row) + "\n");
  }
  appendFileSync(OUT + ".totals", JSON.stringify(c, null, 1) + "\n");
}, 3_600_000);
