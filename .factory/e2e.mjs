// Runs the end-to-end tests that a job's changes add or edit, and those of the resources that they change. Prints the
// result of each test as JSON for Factory. Exits with 1 unless all of them passed.
//
// With `--check`, only looks for missing files and notices, and runs no test. It includes changes that aren't committed.
import { selectChecks, liveResults, excludedTags } from "./checks.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, globSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Factory runs this script without the image's environment, so it sets the Cloudflare proxy and the AWS config for the
// programs that it starts.
process.env.NODE_OPTIONS = `--import ${fileURLToPath(new URL("cloudflare-proxy.mjs", import.meta.url))}`;
process.env.AWS_CONFIG_FILE = fileURLToPath(
  new URL("aws-config", import.meta.url),
);
process.env.AWS_REGION = "eu-west-2";
process.env.NOTATION_E2E_CLOUDFLARE_ZONE_NAME = "notation.run";

const checkOnly = process.argv.includes("--check");

const report = (tests) => {
  console.log(JSON.stringify(tests));
  process.exit(tests.every(({ status }) => status === "passed") ? 0 : 1);
};

/** Runs a command with its output on stderr, because Factory reads the results from stdout. */
const run = (command, args) =>
  spawnSync(command, args, { stdio: ["ignore", 2, 2] }).status === 0;

/** Runs git and returns the lines of its output. */
const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8" }).split("\n").filter(Boolean);

/** Lists the files that differ from the base, by the kind of change that git's `--diff-filter` selects. */
const diff = (filter, ...folders) => [
  ...git(
    "diff",
    "--name-only",
    "--no-renames",
    `--diff-filter=${filter}`,
    process.env.FACTORY_BASE_SHA,
    ...(checkOnly ? [] : ["HEAD"]),
    "--",
    ...folders,
  ),
  ...(checkOnly
    ? git("ls-files", "--others", "--exclude-standard", "--", ...folders)
    : []),
];

const folders = ["packages/cloudflare", "packages/aws"];
const checks = selectChecks({
  paths: diff("d", ...folders),
  added: new Set(diff("A", ...folders)),
  read: (path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
  base: (path) =>
    execFileSync("git", ["show", `${process.env.FACTORY_BASE_SHA}:${path}`], {
      encoding: "utf8",
    }),
  glob: globSync,
});
const { files, failures, lifecycle, typecheck, generated } = checks;
if (failures.length)
  report(failures.map((name) => ({ name, status: "failed" })));
if (checkOnly) report([]);
if (!files.length && !typecheck.size) {
  report([
    {
      name: checks.stamped
        ? "Only blueprint versions changed in resource modules"
        : "No affected end-to-end tests",
      status: "passed",
    },
  ]);
}

const install = ["--frozen-lockfile", "--filter", "!@notation/docs-site"];
if (!run("pnpm", ["install", ...install]) || !run("pok", ["build"])) {
  report([{ name: "Install and build", status: "failed" }]);
}

const tests = [];
for (const spec of generated) {
  if (!run("node", ["packages/codegen/src/cli.ts", "check", spec])) {
    report([{ name: `Regenerate ${spec}`, status: "failed" }]);
  }
}
for (const provider of typecheck) {
  const passed = run("pnpm", [
    "--filter",
    `@notation/${provider}`,
    "typecheck",
  ]);
  tests.push({
    name: `Typecheck ${provider}`,
    status: passed ? "passed" : "failed",
  });
  if (!passed) report(tests);
}
if (!files.length) report(tests);

// The job asks for a repair when a test is skipped, so the tests that this filter leaves out aren't reported.
const output = join(mkdtempSync(join(tmpdir(), "e2e-")), "results.json");
const passed = run("pnpm", [
  "exec",
  "vitest",
  "run",
  "--config",
  "vitest.e2e.config.ts",
  "--tags-filter",
  excludedTags.map((tag) => `!${tag}`).join(" && "),
  "--reporter=default",
  "--reporter=json",
  `--outputFile.json=${output}`,
  ...files,
]);

if (!existsSync(output))
  report([...tests, { name: "vitest", status: "failed" }]);
const { testResults } = JSON.parse(readFileSync(output, "utf8"));
report([...tests, ...liveResults(testResults, lifecycle, passed)]);
