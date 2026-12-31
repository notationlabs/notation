// Runs the end-to-end tests that a job's changes add or edit, and those of the resources that they change. Prints the
// result of each test as JSON for Factory.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, globSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// Factory runs this script without the image's environment, so it sets the Cloudflare proxy and the AWS config for the
// programs that it starts.
process.env.NODE_OPTIONS = `--import ${fileURLToPath(new URL("cloudflare-proxy.mjs", import.meta.url))}`;
process.env.AWS_CONFIG_FILE = fileURLToPath(
  new URL("aws-config", import.meta.url),
);
process.env.AWS_REGION = "eu-west-2";
process.env.NOTATION_E2E_CLOUDFLARE_ZONE_NAME = "notation.run";

const report = (tests) => {
  console.log(JSON.stringify(tests));
  process.exit();
};

/** Runs a command with its output on stderr, because Factory reads the results from stdout. */
const run = (command, args) =>
  spawnSync(command, args, { stdio: ["ignore", 2, 2] }).status === 0;

/**
 * Finds the tests of a Cloudflare resource by the name of its module, and the tests of its service that are in their own
 * folder. The AWS tests cover several modules each, so a change to any AWS resource runs all of them.
 */
const testsOf = (path) => {
  if (path.startsWith("packages/aws/src/"))
    return globSync("packages/aws/test/**/*.e2e.test.ts");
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

/** Lists the files that differ from the base, by the kind of change that git's `--diff-filter` selects. */
const diff = (filter, ...folders) =>
  execFileSync(
    "git",
    [
      "diff",
      "--name-only",
      `--diff-filter=${filter}`,
      process.env.FACTORY_BASE_SHA,
      "HEAD",
      "--",
      ...folders,
    ],
    { encoding: "utf8" },
  )
    .split("\n")
    .filter(Boolean);

const paths = diff("d", "packages/cloudflare", "packages/aws");
const files = [
  ...new Set([
    ...paths.filter((path) => path.endsWith(".e2e.test.ts")),
    ...paths.flatMap(testsOf),
  ]),
];
// A bug fix can be in code that no end-to-end test covers. A new resource must have one.
const untested = [
  ["packages/cloudflare", files],
  // The tests of the other AWS resources always run, so only a test that the change edits can cover the new files.
  ["packages/aws", paths.filter((path) => path.endsWith(".e2e.test.ts"))],
]
  .filter(
    ([folder, tests]) =>
      diff("A", `${folder}/src/resources`).length &&
      !tests.some((path) => path.startsWith(`${folder}/`)),
  )
  .map(([folder]) => ({
    name: `The new files in ${folder}/src/resources have an end-to-end test`,
    status: "failed",
  }));
if (untested.length) report(untested);
if (!files.length)
  report([
    {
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
const excludedTags = ["cost", "bench", "paid"];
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
