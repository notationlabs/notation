import { appendFileSync } from "node:fs";
import { expect, it } from "vitest";
import { buildApplyGraph } from "../../src/apply-graph";
import { orderDeployUnits } from "../../src/cycles";
import {
  defineWorld,
  deployScenario,
  n,
  type Scenario,
} from "../apply-graph-world";
const T = {
  Y: { blocks: [] },
  Z: { blocks: ["Y"] },
  P: { blocks: ["Z"] },
  M: { blocks: [] },
};
const old = [
  { id: "y", type: "Y", deps: [] },
  { id: "z", type: "Z", deps: [n("y")] },
  { id: "p", type: "P", deps: [n("z")] },
  { id: "m", type: "M", deps: [] },
];
const cyc = [
  { id: "p", type: "P", deps: [n("m")] },
  { id: "y", type: "Y", deps: [n("p")] },
  { id: "m", type: "M", deps: [n("y")] },
];
const S: Record<string, Scenario> = {
  zMovesOff: {
    types: T,
    old,
    next: [...cyc, { id: "z", type: "Z", deps: [] }],
    forced: ["y"],
  },
  zKeeps: {
    types: T,
    old,
    next: [...cyc, { id: "z", type: "Z", deps: [n("y")] }],
    forced: ["y"],
  },
  zRemoved: { types: T, old, next: cyc, forced: ["y"] },
  direct: {
    types: { ...T, P: { blocks: ["Y"] } },
    old: [
      { id: "y", type: "Y", deps: [] },
      { id: "p", type: "P", deps: [n("y")] },
      { id: "m", type: "M", deps: [] },
    ],
    next: cyc,
    forced: ["y"],
  },
  zMovesOffCreateFirst: {
    types: { ...T, Z: { blocks: ["Y"], createFirst: true } },
    old,
    next: [...cyc, { id: "z", type: "Z", deps: [] }],
    forced: ["y", "z"],
  },
  directPForced: {
    types: { ...T, P: { blocks: ["Y"] } },
    old: [
      { id: "y", type: "Y", deps: [] },
      { id: "p", type: "P", deps: [n("y")] },
      { id: "m", type: "M", deps: [] },
    ],
    next: cyc,
    forced: ["p", "y"],
  },
  directNotForced: {
    types: { ...T, P: { blocks: ["Y"] } },
    old: [
      { id: "y", type: "Y", deps: [] },
      { id: "p", type: "P", deps: [n("y")] },
      { id: "m", type: "M", deps: [] },
    ],
    next: cyc,
    forced: [],
  },
  notForced: {
    types: T,
    old,
    next: [...cyc, { id: "z", type: "Z", deps: [] }],
    forced: [],
  },
};
it.each(Object.keys(S))("%s", async (name) => {
  const s = S[name]!;
  const w = defineWorld(s.types);
  const { world, runtime, error, paths, next } = await deployScenario(s);
  const out: unknown[] = [
    String((error as Error)?.message ?? "ok"),
    String((error as any)?.cause?.message ?? ""),
    world.calls.join(","),
    world.mismatches(s.next, paths),
  ];
  for (let i = 0; error && i < 3; i++) {
    await runtime.abandon(i ? `a${i - 1}` : "next");
    const e = await runtime.deploy(`a${i}`, next()).then(
      () => "ok",
      (e: Error) => e.message,
    );
    out.push(`retry ${i}: ${e}`);
    if (e === "ok") break;
  }
  appendFileSync(
    "/tmp/zzprobe.txt",
    name + " " + JSON.stringify(out, null, 1) + "\n",
  );
  runtime.close();
});
