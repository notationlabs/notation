import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execa } from "execa";

const files = [
  "packages/reconciler/test/apply-graph/apply-graph.property.test.ts",
  "packages/reconciler/test/apply-graph/apply-graph.oracle.test.ts",
];
const out = "tmp/slow";

type Job = {
  name: string;
  /** The arguments of `vitest run`. */
  args: string[];
  /** The job fails unless a test whose name matches each filter passed. */
  filters: string[];
  env: Record<string, string>;
};

const randomJob = (
  name: string,
  filters: string[],
  env: Record<string, string>,
): Job => ({ name, args: [...files, "-t", filters.join("|")], filters, env });

// The first job runs every test with the tag `slow`. The others run the
// random tests of the apply graph, which the default suite also runs, at
// seeds and counts that it leaves out. The graph tests build 20,000 graphs at
// each seed. The deploy tests run ten times the default number of scenarios.
const jobs: Job[] = [
  { name: "tagged", args: ["--tags-filter", "slow"], filters: [], env: {} },
  ...[1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000].map((seed) =>
    randomJob(
      `graphs-${seed}`,
      ["refuses no state", "credential chains", "retired", "for a placeholder"],
      {
        APPLY_GRAPH_RANDOM_SEED: String(seed),
        APPLY_GRAPH_RANDOM_GRAPHS: "20000",
      },
    ),
  ),
  ...[1000, 2000, 3000].flatMap((seed) =>
    Object.entries({
      once: "converges in one deploy",
      deletes: "plans every delete",
      failure: "after a failure of any operation",
      "three-deploys": "within three deploys",
    }).map(([name, filter]) =>
      randomJob(`deploys-${seed}-${name}`, [filter], {
        APPLY_GRAPH_RANDOM_SEED: String(seed),
        APPLY_GRAPH_RANDOM: "1500",
        APPLY_GRAPH_RANDOM_FAILURES: "150",
        APPLY_GRAPH_RANDOM_AFTER_FAILURE: "3000",
      }),
    ),
  ),
];

/**
 * Runs the slow tests that deploy to no provider account. With SLOW_ONLY, it
 * runs only the jobs whose name starts with it, such as `deploys-2000`.
 */
export async function runSlowLocal(): Promise<void> {
  mkdirSync(out, { recursive: true });
  const size = Number(process.env.SLOW_JOBS ?? 3);
  if (!Number.isInteger(size) || size < 1) {
    throw new Error(
      `SLOW_JOBS must be a whole number of at least 1, not ${process.env.SLOW_JOBS}`,
    );
  }
  const only = process.env.SLOW_ONLY ?? "";
  const queue = jobs.filter(({ name }) => name.startsWith(only));
  if (queue.length === 0) throw new Error(`No slow job starts with ${only}`);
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
            ...job.args,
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
          result.exitCode === 0 && passed.length > 0 && unmatched.length === 0
            ? "passed"
            : "failed";
        if (status === "failed") failed.push(job.name);
        console.log(
          `${job.name}: ${status} in ${seconds} s, log ${log}` +
            (unmatched.length > 0
              ? `, no test passed for ${unmatched.join(", ")}`
              : passed.length === 0
                ? ", no test passed"
                : ""),
        );
      }
    }),
  );
  console.log(`Reports: ${out}/*.jsonl`);
  if (failed.length > 0) {
    throw new Error(`The slow tests failed: ${failed.join(", ")}`);
  }
}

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
