import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCommand } from "@pokit/core";
import { execa } from "execa";

const file = "packages/reconciler/test/bench/reconciler.bench.test.ts";
const out = "tmp/bench";

type Result = {
  fixture: string;
  graph: {
    firstMs: number;
    repeatMs: number[];
    graphs: number;
    nodes: number;
    edges: number;
    refused: string[];
  };
  deploy: Record<string, number | string | undefined>;
  again: { failed?: string; calls: number; mismatches: number };
  expectedRefused: string[];
  maxRssMb: number;
};

// Runs each fixture of the reconciler benchmark in a fresh process,
// `BENCH_RUNS` times (3 by default), one process at a time.
// `BENCH_FILTER` selects the fixtures whose name matches it, a regular
// expression, and
// `BENCH_LABEL` names the report, `tmp/bench/<label>.jsonl`.
export const command = defineCommand({
  label: "Benchmark the apply graph and deploy of the reconciler",
  run: async () => {
    mkdirSync(out, { recursive: true });
    const runs = Number(process.env.BENCH_RUNS ?? 3);
    const label = process.env.BENCH_LABEL ?? "bench";
    const filter = process.env.BENCH_FILTER ?? "";
    const report = join(out, `${label}.jsonl`);
    rmSync(report, { force: true });
    const listed = await execa("pnpm", [
      "exec",
      "vitest",
      "list",
      file,
      "--tags-filter",
      "bench",
      "--json",
    ]);
    const names = (JSON.parse(listed.stdout) as { name: string }[])
      .map(({ name }) => name.split(" > ").at(-1)!)
      .filter(
        (name) => name !== "selects a fixture" && new RegExp(filter).test(name),
      );
    for (const name of names) {
      for (let run = 0; run < runs; run++) {
        const result = await execa(
          "pnpm",
          ["exec", "vitest", "run", file, "--tags-filter", "bench"],
          {
            env: {
              BENCH_FIXTURE: name,
              BENCH_OUT: report,
            },
            reject: false,
            all: true,
          },
        );
        if (result.exitCode !== 0) {
          writeFileSync(join(out, `${label}.error.log`), result.all ?? "");
          throw new Error(`${name} failed, see ${out}/${label}.error.log`);
        }
      }
      console.log(summarize(name, read(report, name)));
    }
    console.log(`Report: ${report}`);
  },
});

function read(path: string, name: string): Result[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Result)
    .filter(({ fixture }) => fixture === name);
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
};
const ms = (value: number) => value.toFixed(value < 10 ? 2 : 0);

function summarize(name: string, results: Result[]): string {
  const [one] = results;
  if (!one) return `${name}: no result`;
  const repeats = results.flatMap(({ graph }) => graph.repeatMs);
  const deploys = results.map(({ deploy }) => deploy.ms as number);
  const refused = one.graph.refused.join(" ") || "-";
  const quiet = results.every(
    ({ again }) => !again.failed && again.calls === 0 && again.mismatches === 0,
  );
  const unrelated = results
    .map(({ deploy }) => deploy.firstUnrelatedMs as number | undefined)
    .filter((value): value is number => value !== undefined);
  return [
    name.padEnd(30),
    `graphs ${one.graph.graphs}`,
    `nodes ${one.graph.nodes}/${one.graph.edges}`,
    `first ${ms(median(results.map(({ graph }) => graph.firstMs)))}`,
    `build ${ms(median(repeats))} (max ${ms(Math.max(...repeats))})`,
    `deploy ${ms(median(deploys))} (max ${ms(Math.max(...deploys))})`,
    ...(unrelated.length > 0 ? [`unrelated ${ms(median(unrelated))}`] : []),
    `calls ${one.deploy.mutations} rot ${one.deploy.rotations} del ${one.deploy.deletes}`,
    `steps ${one.deploy.steps} writes ${one.deploy.storeWrites}`,
    `peak ${one.deploy.peakInFlight}`,
    `loop ${ms(Math.max(...results.map(({ deploy }) => deploy.eventLoopMaxMs as number)))}`,
    `rss ${Math.round(Math.max(...results.map(({ maxRssMb }) => maxRssMb)))}`,
    `refused ${refused}`,
    ...(one.deploy.failed ? ["failed"] : []),
    ...(one.deploy.mismatches ? [`mismatches ${one.deploy.mismatches}`] : []),
    quiet ? "quiet" : "NOT QUIET",
  ].join(" | ");
}
