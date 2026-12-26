// Runs the end-to-end tests that a job's changes add or edit, and prints the result of each test as JSON for Factory.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const report = (tests) => {
  console.log(JSON.stringify(tests));
  process.exit();
};

/** Runs a command with its output on stderr, because Factory reads the results from stdout. */
const run = (command, args) =>
  spawnSync(command, args, { stdio: ["ignore", 2, 2] }).status === 0;

const changed = execFileSync(
  "git",
  [
    "diff",
    "--name-only",
    "--diff-filter=d",
    process.env.FACTORY_BASE_SHA,
    "HEAD",
    "--",
    "packages/cloudflare/**/*.e2e.test.ts",
  ],
  { encoding: "utf8" },
);
const files = changed.split("\n").filter(Boolean);
if (!files.length)
  report([
    {
      name: "The change adds or edits an end-to-end test in packages/cloudflare",
      status: "failed",
    },
  ]);

const install = [
  "install",
  "--frozen-lockfile",
  "--filter",
  "!@notation/docs-site",
];
// The second install links the CLI that the build made.
if (
  !run("pnpm", install) ||
  !run("pnpm", ["exec", "pok", "build"]) ||
  !run("pnpm", install)
) {
  report([{ name: "Install and build", status: "failed" }]);
}

const output = join(mkdtempSync(join(tmpdir(), "e2e-")), "results.json");
const passed = run("pnpm", [
  "exec",
  "vitest",
  "run",
  "--config",
  "vitest.e2e.config.ts",
  "--tags-filter",
  "!cost && !bench",
  "--reporter=default",
  "--reporter=json",
  `--outputFile.json=${output}`,
  ...files,
]);

const tests = [];
for (const file of JSON.parse(readFileSync(output, "utf8")).testResults) {
  const path = relative(process.cwd(), file.name);
  for (const { fullName, status } of file.assertionResults) {
    tests.push({
      name: `${path}: ${fullName}`,
      status: ["passed", "failed"].includes(status) ? status : "skipped",
    });
  }
  // A failed import or cleanup fails the file, but none of its tests.
  if (
    file.status === "failed" &&
    !file.assertionResults.some(({ status }) => status === "failed")
  ) {
    tests.push({ name: `${path}: setup and cleanup`, status: "failed" });
  }
}
if (!passed && !tests.some(({ status }) => status === "failed"))
  tests.push({ name: "vitest", status: "failed" });
report(tests);
