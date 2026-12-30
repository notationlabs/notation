// Runs the end-to-end tests that a job's changes add or edit, and those of the resources that they change. Prints the
// result of each test as JSON for Factory.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, globSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// Factory runs this script without the image's environment, so it sets the proxy for the programs that it starts.
process.env.NODE_OPTIONS = `--import ${fileURLToPath(new URL("cloudflare-proxy.mjs", import.meta.url))}`;

const report = (tests) => {
  console.log(JSON.stringify(tests));
  process.exit();
};

/** Runs a command with its output on stderr, because Factory reads the results from stdout. */
const run = (command, args) =>
  spawnSync(command, args, { stdio: ["ignore", 2, 2] }).status === 0;

/** Finds the tests of a resource by the name of its module, and the tests of its service that are in their own folder. */
const testsOf = (path) => {
  const [, service, name] =
    /^packages\/cloudflare\/src\/resources\/([\w-]+)\/([\w-]+)\.ts$/.exec(
      path,
    ) ?? [];
  if (!service) return [];
  const own = `packages/cloudflare/test/resources/${name}.e2e.test.ts`;
  return [
    ...(existsSync(own) ? [own] : []),
    ...globSync(`packages/cloudflare/test/${service}/*.e2e.test.ts`),
  ];
};

const changed = execFileSync(
  "git",
  [
    "diff",
    "--name-only",
    "--diff-filter=d",
    process.env.FACTORY_BASE_SHA,
    "HEAD",
    "--",
    "packages/cloudflare",
  ],
  { encoding: "utf8" },
);
const paths = changed.split("\n").filter(Boolean);
const files = [
  ...new Set([
    ...paths.filter((path) => path.endsWith(".e2e.test.ts")),
    ...paths.flatMap(testsOf),
  ]),
];
// A bug fix can be in code that no end-to-end test covers. A new resource must have one.
const added = execFileSync(
  "git",
  [
    "diff",
    "--name-only",
    "--diff-filter=A",
    process.env.FACTORY_BASE_SHA,
    "HEAD",
    "--",
    "packages/cloudflare/src/resources",
  ],
  { encoding: "utf8" },
);
if (!files.length)
  report([
    added
      ? {
          name: "The new files in packages/cloudflare/src/resources have an end-to-end test",
          status: "failed",
        }
      : {
          name: "No end-to-end test covers a file that the change edits",
          status: "passed",
        },
  ]);

// The docs site depends on a private repository.
const install = ["--frozen-lockfile", "--filter", "!@notation/docs-site"];
if (!run("pnpm", ["install", ...install]) || !run("pok", ["build"])) {
  report([{ name: "Install and build", status: "failed" }]);
}

// Factory asks for a repair when a test is skipped, so the tests that this filter leaves out aren't reported.
const excludedTags = ["cost", "bench"];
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

const tests = [];
for (const file of JSON.parse(readFileSync(output, "utf8")).testResults) {
  const path = relative(process.cwd(), file.name);
  for (const { fullName, status, tags } of file.assertionResults) {
    if (tags.some((tag) => excludedTags.includes(tag))) continue;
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
if (!tests.length)
  tests.push({ name: "At least one end-to-end test runs", status: "failed" });
if (!passed && !tests.some(({ status }) => status === "failed"))
  tests.push({ name: "vitest", status: "failed" });
report(tests);
