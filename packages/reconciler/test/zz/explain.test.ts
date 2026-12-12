import { appendFileSync, readFileSync } from "node:fs";
const LOG = (...a: unknown[]) =>
  appendFileSync("/tmp/cj/explain.txt", a.map(String).join(" ") + "\n");
import { it } from "vitest";
import { defineWorld } from "../apply-graph-world";
import { createRuntime } from "../credentials-runtime";
import { inputFromWorld, oracle } from "./oracle";
import { RULES } from "./join.test";
it("explains the state that stays stuck after a failure", async () => {
  const { s, op } = JSON.parse(
    readFileSync("/tmp/cj/a14.fail", "utf8").split("\n")[0]!,
  );
  for (const [first, later] of [
    ["detach", "detach"],
    ["detach", "exempt"],
    ["exempt", "exempt"],
    ["main", "main"],
  ] as const) {
    Object.assign(process.env, RULES[first]);
    const w = defineWorld(s.types),
      rt = createRuntime({ registry: w.registry });
    const paths = Object.fromEntries(
      s.forced.map((id: string) => [id, "/new/"]),
    );
    await rt.deploy("old", w.declare(s.old, {}));
    w.calls.length = 0;
    w.failing.add(op);
    const out: string[] = [];
    for (let k = 0; k < 3; k++) {
      const e = await rt.deploy(`n${k}`, w.declare(s.next, paths)).then(
        () => "ok",
        (e: Error) => e.message.split("\n")[2]!,
      );
      out.push(w.calls.splice(0).join(",") + " => " + e);
      if (k === 0) {
        LOG(first, later, JSON.stringify([...w.live]));
        for (const forced of [[], ["x3"], ["x0", "x3"]]) {
          const o: any = oracle({
            ...inputFromWorld(s, w.live as any, forced),
            keepPlaceholder: true,
          });
          LOG("oracle forced", forced, o.feasible, o.order?.join(", "));
        }
      }
      await rt.abandon(`n${k}`);
      Object.assign(process.env, RULES[later]);
      if (e === "ok") break;
    }
    LOG(out.join("\n"));
    rt.close();
  }
}, 60000);
