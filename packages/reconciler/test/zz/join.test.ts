/**
 * Compares rules on the join generator. Env: ZZ_OUT, ZZ_N, ZZ_SEED, ZZ_CRED=1,
 * ZZ_FAIL=1 (inject each operation's failure into the detach deploys),
 * ZZ_SAMPLE (share of the other graphs that are deployed too).
 */
import { appendFileSync } from "node:fs";
import { it } from "vitest";
import { buildApplyGraph } from "../../src/apply-graph";
import {
  assertCycleDeletesOrdered,
  orderDeployUnits,
  ResourceCycleError,
} from "../../src/cycles";
import { credentialConsumers } from "../../src/credentials";
import { defineWorld, type Scenario } from "../apply-graph-world";
import { createRuntime } from "../credentials-runtime";
import { surelyReplaced, unsafeDeletes } from "./check";
import { inputFromScenario, oracle } from "./oracle";
import { randomScenario, rng } from "./gen";
const OUT = process.env.ZZ_OUT!,
  N = Number(process.env.ZZ_N),
  SEED = Number(process.env.ZZ_SEED);
const CRED = Boolean(process.env.ZZ_CRED),
  FAIL = Boolean(process.env.ZZ_FAIL),
  SAMPLE = Number(process.env.ZZ_SAMPLE ?? 0);
export const RULES = {
  main: { OLD_RULE: "1", NO_DETACH: "1" },
  exempt: { OLD_RULE: "", NO_DETACH: "1" },
  detach: { OLD_RULE: "", NO_DETACH: "" },
} as const;
const use = (rule: keyof typeof RULES) =>
  Object.assign(process.env, RULES[rule]);
const yOf = (node: string) =>
  decodeURIComponent(
    node.startsWith("replace-delete:")
      ? node.split(":")[1]!
      : node.split(":")[2]!,
  );
/** Deploys old, then next up to 4 times; `failure` fails once in the first. */
export async function run(
  s: Scenario,
  rule: keyof typeof RULES,
  failure?: string,
  then: "next" | "old" = "next",
) {
  use(rule);
  const world = defineWorld(s.types);
  const rt = createRuntime({ registry: world.registry });
  const paths = Object.fromEntries(s.forced.map((id) => [id, "/new/"]));
  // Deploy refuses some cycles that take credentials, before any change.
  if (
    await rt.deploy("old", world.declare(s.old, {})).then(
      () => false,
      () => true,
    )
  ) {
    rt.close();
    return { outcome: "old refused", first: "", errors: [], left: [] };
  }
  world.calls.length = 0;
  if (failure) world.failing.add(failure);
  let first = "",
    outcome = "stuck";
  const errors: string[] = [];
  let left: string[] = [];
  for (let k = 0; k < 5; k++) {
    const back = then === "old" && k > 0;
    const e = await rt
      .nextProcess(
        `n${k}`,
        back ? world.declare(s.old, {}) : world.declare(s.next, paths),
      )
      .then(
        () => undefined,
        (e: Error) => e,
      );
    if (k === 0) first = world.calls.join(",");
    if (!e) {
      left = back
        ? world.mismatches(s.old, {})
        : world.mismatches(s.next, paths);
      outcome = left.length ? "left over" : k ? "ok after retries" : "ok";
      break;
    }
    if (ResourceCycleError.is(e)) {
      outcome = k ? "refused later" : "refused";
      errors.push(e.message);
      break;
    }
    errors.push(e.message);
    await rt.abandon(`n${k}`);
  }
  rt.close();
  return { outcome, first, errors: errors.slice(0, 2), left };
}
it.skipIf(!OUT)(
  "sweeps",
  async () => {
    const r = rng(SEED),
      pick = rng(SEED + 1e6);
    const c: Record<string, number> = {};
    const bump = (k: string, n = 1) => (c[k] = (c[k] ?? 0) + n);
    for (let i = 0; i < N; i++) {
      const s = randomScenario(r, {
        cycle: r() < 0.5,
        mutate: 0.6,
        credentials: CRED,
      });
      const w = defineWorld(s.types);
      const res = w.declare(s.next, {});
      let units, oldUnits;
      try {
        units = orderDeployUnits(res);
        oldUnits = orderDeployUnits(w.declare(s.old, {}));
        for (const u of [...units, ...oldUnits]) assertCycleDeletesOrdered(u);
        if (process.env.LIFT) {
          let strict = true;
          process.env.LIFT = "";
          try {
            for (const u of [...units, ...oldUnits])
              assertCycleDeletesOrdered(u);
          } catch {
            strict = false;
          }
          process.env.LIFT = "1";
          if (strict) {
            bump("not lifted");
            continue;
          }
        }
      } catch {
        bump("cycle refused");
        continue;
      }
      if (!units.some((u) => u.placeholders.length)) {
        bump("no cycle");
        continue;
      }
      bump("graphs");
      const records = s.old
        .filter((x) => !s.types[x.type]!.source)
        .map(({ id, type, deps }) => ({
          version: 1,
          id,
          type: `test/apply-graph/${type}`,
          provider: "test",
          config: {},
          params: {},
          output: {},
          dependsOn: deps.map((d) => d.id).sort(),
          lastOperation: "create",
          lastOperationAt: "x",
        })) as any;
      const build = (rule: keyof typeof RULES) => {
        use(rule);
        return buildApplyGraph({
          units,
          records,
          registry: w.registry as any,
          credentials: credentialConsumers(res),
        });
      };
      const g = build("detach"),
        m = build("main");
      if (g.unorderable.size) bump("detach: refused graph");
      if (m.unorderable.size) bump("main: refused graph");
      const strip = g.nodes.filter((n) => n.detachFrom);
      // Every delete that can run while a record uses its target, and that no
      // `del-for` node detaches.
      const unsafe = unsafeDeletes(g, units, records, w.registry as any).filter(
        ({ node, user }) => {
          const y = yOf(node);
          if (
            g.unorderable.has(y) ||
            s.types[s.old.find((x) => x.id === y)!.type]!.createFirst
          )
            return false;
          const x = decodeURIComponent(node.split(":")[1]!);
          return !strip.some(
            (n) =>
              n.replaced === y &&
              n.resourceId === user &&
              n.detachFrom!.includes(x),
          );
        },
      );
      if (unsafe.length) bump("detach: unsafe graph");
      const flagged = strip.some(
        (n) =>
          !s.types[s.old.find((x) => x.id === n.replaced)!.type]!.createFirst,
      );
      if (flagged) bump("detachable graphs");
      if (!flagged && !unsafe.length && pick() >= SAMPLE) continue;
      if (process.env.ZZ_AFTER) {
        // One random failure, the same for each rule, then the next code again.
        const calls = (await run(s, "detach")).first
          .split(",")
          .filter((op) => /^(create|update|delete|rotate) /.test(op));
        if (calls.length === 0) continue;
        const op = calls[Math.floor(pick() * calls.length)]!;
        const a: any = {};
        for (const rule of ["main", "exempt", "detach"] as const)
          a[rule] = await run(s, rule, op);
        bump(
          `after a failure, ${flagged ? "detachable" : "other"} | main ${a.main.outcome} | exempt ${a.exempt.outcome} | detach ${a.detach.outcome}`,
        );
        if (Object.values(a).some((x: any) => !x.outcome.startsWith("ok")))
          appendFileSync(
            OUT,
            JSON.stringify({ i, seed: SEED, s, strip, op, a }) + "\n",
          );
        continue;
      }
      const tag = flagged ? "detachable" : "other";
      const rows: any = {};
      for (const rule of ["main", "exempt", "detach"] as const)
        rows[rule] = await run(s, rule);
      // The pane's idea: replace P too, when a member that it must leave is surely replaced.
      const sure = surelyReplaced(s);
      const ps = [
        ...new Set(
          strip.filter((n) => sure.has(n.replaced!)).map((n) => n.resourceId),
        ),
      ];
      if (ps.length)
        rows.replaceP = await run(
          { ...s, forced: [...new Set([...s.forced, ...ps])] },
          "exempt",
        );
      bump(
        `${tag} | main ${rows.main.outcome} | exempt ${rows.exempt.outcome} | detach ${rows.detach.outcome}${ps.length ? ` | replaceP ${rows.replaceP.outcome}` : ""}`,
      );
      const used = rows.detach.first !== rows.exempt.first;
      if (used) bump(`${tag}: calls differ from exempt`);
      if (used && !rows.exempt.outcome.startsWith("stuck")) {
        const sorted = (x: string) => x.split(",").sort().join();
        bump(
          `${tag}: exempt works, ${sorted(rows.detach.first) === sorted(rows.exempt.first) ? "same calls in another order" : "other calls"}`,
        );
        appendFileSync(
          OUT + ".diff",
          JSON.stringify({ i, seed: SEED, s, strip, rows }) + "\n",
        );
      }
      const deletes = (x: string) =>
        x.split(",").filter((op) => op.startsWith("delete ")).length;
      if (ps.length && rows.exempt.outcome.startsWith("stuck")) {
        bump("stuck: deletes, detach", deletes(rows.detach.first));
        bump("stuck: deletes, replaceP", deletes(rows.replaceP.first));
      }
      const bad = !["ok", "old refused", "refused"].includes(
        rows.detach.outcome,
      );
      if (bad || rows.exempt.outcome.startsWith("stuck") || unsafe.length) {
        const keep = CRED
          ? undefined
          : oracle({ ...inputFromScenario(s), keepPlaceholder: true }, 300_000)
              .feasible;
        appendFileSync(
          OUT,
          JSON.stringify({
            i,
            seed: SEED,
            s,
            strip,
            unsafe,
            sure: [...sure],
            keep,
            rows,
          }) + "\n",
        );
      }
      if (FAIL && used) {
        const ops = [
          ...new Set<string>(
            rows.detach.first
              .split(",")
              .filter((op: string) =>
                /^(create|update|delete|rotate) /.test(op),
              ),
          ),
        ];
        for (const op of ops)
          for (const then of ["next", "old"] as const) {
            const a = await run(s, "detach", op, then);
            bump(`failure, then ${then}: ${a.outcome}`);
            if (!a.outcome.startsWith("ok"))
              appendFileSync(
                OUT + ".fail",
                JSON.stringify({ i, seed: SEED, s, op, then, a }) + "\n",
              );
          }
      }
    }
    appendFileSync(OUT + ".totals", JSON.stringify(c, null, 1) + "\n");
  },
  7_200_000,
);
