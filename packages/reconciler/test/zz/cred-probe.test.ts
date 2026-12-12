import { appendFileSync } from "node:fs";
import { it } from "vitest";
import { n, type Scenario } from "../apply-graph-world";
import { run } from "./join.test";
const c = (id: string) => ({ id, key: false, credential: true });
const types = {
  K: { blocks: [], producer: true },
  Y: { blocks: [] },
  P: { blocks: ["Y"] },
  M: { blocks: [] },
};
const k = { id: "k", type: "K", deps: [] };
const make = (had: boolean, takes: boolean, forced: string[]): Scenario => ({
  types,
  forced,
  old: [
    k,
    { id: "y", type: "Y", deps: [] },
    { id: "p", type: "P", deps: [n("y"), ...(had ? [c("k")] : [])] },
    { id: "m", type: "M", deps: [] },
  ],
  next: [
    k,
    { id: "p", type: "P", deps: [...(takes ? [c("k")] : []), n("m")] },
    { id: "y", type: "Y", deps: [n("p")] },
    { id: "m", type: "M", deps: [n("y")] },
  ],
});
const S: Record<string, Scenario> = {
  "new credential": make(false, true, ["y"]),
  "kept credential": make(true, true, ["y"]),
  "kept credential, producer replaced": make(true, true, ["y", "k"]),
  "dropped credential": make(true, false, ["y"]),
  "new credential, producer replaced": make(false, true, ["y", "k"]),
};
it.each(Object.keys(S))("%s", async (name) => {
  for (const rule of ["exempt", "detach"] as const)
    appendFileSync(
      "/tmp/cj/cred-probe.txt",
      `${name} | ${rule} | ${JSON.stringify(await run(S[name]!, rule))}\n`,
    );
});
