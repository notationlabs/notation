/** Crashes the next deploy after each step of a detach, and redelivers it. */
import { appendFileSync, readFileSync } from "node:fs";
import { it } from "vitest";
import { defineWorld, n, type Scenario } from "../apply-graph-world";
import { createRuntime } from "../credentials-runtime";
import { RULES } from "./join.test";
const read = (f: string) =>
  readFileSync(f, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).s as Scenario);
async function go(s: Scenario, at?: string) {
  const keys: string[] = [];
  let on = false;
  const world = defineWorld(s.types);
  const rt = createRuntime({
    registry: world.registry,
    crashAfterStep: {
      test: (k: string) => {
        if (on) keys.push(k);
        return on && k === at;
      },
    } as RegExp,
  });
  const paths = Object.fromEntries(s.forced.map((id) => [id, "/new/"]));
  await rt.deploy("old", world.declare(s.old, {}));
  world.calls.length = 0;
  on = true;
  const e = await rt.nextProcess("next", world.declare(s.next, paths)).then(
    () => undefined,
    (e: Error) => e,
  );
  const before = world.calls.join();
  let redelivered = "",
    next = "";
  if (at) {
    if (!String(e?.message).includes("simulated process crash")) {
      rt.close();
      return {
        keys,
        crashed: false,
        redelivered: String(e?.message),
        next,
        calls: "",
      };
    }
    await rt.abandon("next");
    redelivered = await rt
      .nextProcess("next", world.declare(s.next, paths))
      .then(
        () => "ok",
        (e: Error) => e.message,
      );
    await rt.abandon("next");
    next = await rt.nextProcess("again", world.declare(s.next, paths)).then(
      () => "ok",
      (e: Error) => e.message,
    );
    if (world.mismatches(s.next, paths).length)
      next += " mismatch " + world.mismatches(s.next, paths);
  }
  rt.close();
  return {
    keys,
    crashed: true,
    redelivered,
    next,
    calls: before + " / " + world.calls.join(),
  };
}
it("survives a crash after each step of a detach", async () => {
  Object.assign(process.env, RULES.detach);
  const T = { Y: { blocks: [] }, P: { blocks: ["Y"] }, M: { blocks: [] } };
  const small: Scenario = {
    types: T,
    forced: ["y"],
    old: [
      { id: "y", type: "Y", deps: [] },
      { id: "p", type: "P", deps: [n("y")] },
      { id: "m", type: "M", deps: [] },
    ],
    next: [
      { id: "p", type: "P", deps: [n("m")] },
      { id: "y", type: "Y", deps: [n("p")] },
      { id: "m", type: "M", deps: [n("y")] },
    ],
  };
  const cred = [21, 22, 23, 24].flatMap((s) => read(`/tmp/cj/cred${s}`));
  const c: Record<string, number> = {};
  for (const [i, s] of [small, ...read("/tmp/cj/a11"), ...cred].entries()) {
    const { keys } = await go(s);
    for (const key of [...new Set(keys)].filter((k) => k.includes(":detach"))) {
      if (i === 0) appendFileSync("/tmp/cj/crash-keys.txt", key + "\n");
      const r = await go(s, key);
      const k = r.crashed
        ? `redelivery ${r.redelivered === "ok" ? "ok" : "failed"}, next deploy ${r.next === "ok" ? "ok" : "failed"}`
        : "did not crash";
      c[k] = (c[k] ?? 0) + 1;
      if (r.next !== "ok" || r.redelivered !== "ok")
        appendFileSync(
          "/tmp/cj/crash-bad.jsonl",
          JSON.stringify({ i, key, ...r, keys: undefined, s }) + "\n",
        );
    }
  }
  appendFileSync("/tmp/cj/crash.totals", JSON.stringify(c, null, 1) + "\n");
}, 3_000_000);
