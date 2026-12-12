import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCommand } from "@pokit/core";
import { execa } from "execa";

const file = "packages/reconciler/test/apply-graph-random.test.ts";
const out = "tmp/sweep";

type Job = { name: string; filters: string[]; env: Record<string, string> };

// The random tests of the apply graph at seeds and counts that the default
// suite leaves out. The graph tests build 20,000 graphs at each seed. The
// deploy tests run ten times the default number of scenarios.
const jobs: Job[] = [
  ...[1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000].map(
    (seed) => ({
      name: `graphs-${seed}`,
      filters: [
        "refuses no state",
        "credential chains",
        "retired",
        "for a placeholder",
      ],
      env: {
        APPLY_GRAPH_RANDOM_SEED: String(seed),
        APPLY_GRAPH_RANDOM_GRAPHS: "20000",
      },
    }),
  ),
  ...[1000, 2000, 3000].map((seed) => ({
    name: `deploys-${seed}`,
    filters: ["converges", "plans every delete"],
    env: {
      APPLY_GRAPH_RANDOM_SEED: String(seed),
      APPLY_GRAPH_RANDOM: "1500",
      APPLY_GRAPH_RANDOM_FAILURES: "150",
      APPLY_GRAPH_RANDOM_AFTER_FAILURE: "3000",
    },
  })),
];

export const command = defineCommand({
  label: "Run the random tests of the apply graph at more seeds and counts",
  run: async () => {
    mkdirSync(out, { recursive: true });
    const size = Number(process.env.SWEEP_JOBS ?? 3);
    if (!Number.isInteger(size) || size < 1) {
      throw new Error(
        `SWEEP_JOBS must be a whole number of at least 1, not ${process.env.SWEEP_JOBS}`,
      );
    }
    const queue = [...jobs];
    const failed: string[] = [];
    // Each job is a Vitest process of its own, as the seed and counts are
    // read from the environment when the test file loads.
    await Promise.all(
      Array.from({ length: size }, async () => {
        for (let job = queue.shift(); job; job = queue.shift()) {
          const log = join(out, `${job.name}.log`);
          const report = join(out, `${job.name}.jsonl`);
          const results = join(out, `${job.name}.results.json`);
          // The tests append to the report.
          rmSync(report, { force: true });
          rmSync(results, { force: true });
          const started = Date.now();
          const result = await execa(
            "pnpm",
            [
              "exec",
              "vitest",
              "run",
              file,
              "-t",
              job.filters.join("|"),
              "--reporter=default",
              "--reporter=json",
              `--outputFile.json=${results}`,
            ],
            {
              env: {
                ...job.env,
                APPLY_GRAPH_RANDOM_REPORT: report,
                APPLY_GRAPH_RANDOM_TIMEOUT: "7200000",
              },
              reject: false,
              all: true,
            },
          );
          writeFileSync(log, result.all ?? "");
          const seconds = Math.round((Date.now() - started) / 1000);
          // Vitest skips the tests that `-t` does not match and still exits
          // with 0, so a filter that a renamed test no longer matches would
          // pass without running it.
          const passed = passedTests(results);
          const unmatched = job.filters.filter(
            (filter) => !passed.some((name) => name.match(filter)),
          );
          const status =
            result.exitCode === 0 && unmatched.length === 0
              ? "passed"
              : "failed";
          if (status === "failed") failed.push(job.name);
          console.log(
            `${job.name}: ${status} in ${seconds} s, log ${log}` +
              (unmatched.length > 0
                ? `, no test passed for ${unmatched.join(", ")}`
                : ""),
          );
        }
      }),
    );
    console.log(`Reports: ${out}/*.jsonl`);
    if (failed.length > 0) {
      throw new Error(`The sweep failed: ${failed.join(", ")}`);
    }
  },
});

/** The full names of the tests that passed, from Vitest's JSON report. */
function passedTests(path: string): string[] {
  let report: {
    testResults: {
      assertionResults: { fullName: string; status: string }[];
    }[];
  };
  try {
    report = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return [];
  }
  return report.testResults.flatMap((file) =>
    file.assertionResults
      .filter((test) => test.status === "passed")
      .map((test) => test.fullName),
  );
}
