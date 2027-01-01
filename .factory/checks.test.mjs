import assert from "node:assert/strict";
import { test } from "node:test";
import { liveResults, selectChecks, versionOnly } from "./checks.mjs";

const module = "packages/cloudflare/src/resources/widgets/widget.ts";
const decisions = module.replace(".ts", ".resource.json");
const example = "packages/cloudflare/test/resources/widget.example.ts";
const live = "packages/cloudflare/test/resources/widget.e2e.test.ts";
const unit = "packages/cloudflare/test/resources/widget.test.ts";
const resource = 'resource({ type: "cloudflare/widgets/Widget" })';
const unrelated = "packages/cloudflare/test/resources/other.e2e.test.ts";
const citation =
  " * Follows the blueprint `cloudflare/widgets/widget` at version 1.2.3.";
const aws = "packages/aws/src/resources/jobs/job.ts";
const awsTest = "packages/aws/test/resources/job.e2e.test.ts";
const awsOther = "packages/aws/test/resources/queue.e2e.test.ts";
function select(files, paths = Object.keys(files), added = paths) {
  return selectChecks({
    paths,
    added: new Set(added),
    read: (path) => files[path],
    base: () => citation,
    glob: (path) =>
      path.startsWith("docs/")
        ? ["docs/service.md"]
        : path.includes("/aws/")
          ? [awsTest, awsOther]
          : [],
  });
}

test("standard is the default and another live file cannot cover a new resource", () => {
  const checks = select({ [module]: resource, [live]: "example" });
  assert.deepEqual(checks.failures, []);
  assert.deepEqual([...checks.lifecycle], [live]);
  assert.equal(
    select({ [module]: resource, [unrelated]: "test" }).failures.length,
    1,
  );
  assert.deepEqual(select({ [example]: "new example" }).files, [live]);
});

test("a new helper needs no live test, but a resource that its service exports does", () => {
  const index = module.replace("widget.ts", "index.ts");
  const files = { [module]: "export const parse = 1;", [index]: "" };
  assert.deepEqual(select(files).failures, []);
  files[index] = 'export * from "./widget";';
  assert.equal(select(files).failures.length, 1);
  files[index] = "";
  files[module] = resource;
  assert.equal(select(files).failures.length, 1);
});

test("core needs a unit test, even when only the decisions changed", () => {
  const files = {
    [module]: "resource",
    [decisions]: '{"level":"core"}',
    [live]: "example",
  };
  assert.match(select(files, [decisions]).failures[0], /unit tests/);
  const checks = select({ ...files, [unit]: "unit" }, [decisions]);
  assert.deepEqual(checks.failures, []);
  assert.deepEqual(checks.generated, [decisions]);
  assert.deepEqual(checks.files, [live]);
});

test("untested requires the replacement guard and only typechecks its package", () => {
  const files = {
    [aws]: "// Checking level: untested",
    [awsTest]: "test",
    "packages/aws/src/resources/index.ts": "export",
    "packages/aws/src/resources/utils/aws-clients.ts": "client",
  };
  assert.match(select(files).failures[0], /untested: true/);
  files[aws] += '\n  type: "aws/jobs/Job",\n  untested: true,';
  assert.match(select(files).failures[0], /service page/);
  files["docs/service.md"] = "## Job **Untested**";
  const checks = select(files);
  assert.deepEqual(checks.failures, []);
  assert.deepEqual(checks.files, []);
  assert.deepEqual([...checks.typecheck], ["aws"]);
  assert.deepEqual(
    select({ ...files, [module]: "resource", [live]: "test" }).files,
    [live],
  );
});

test("unknown levels fail", () => {
  assert.match(
    select({ [module]: "// Checking level: other" }).failures[0],
    /Unknown/,
  );
});

test("only a change to the cited version skips a resource's checks", () => {
  const updated = citation.replace("1.2.3", "1.3.0");
  assert.equal(versionOnly(citation, updated), true);
  assert.equal(
    versionOnly(citation, updated.replace("widget", "other")),
    false,
  );
  assert.equal(versionOnly(citation, updated + "\nresource()"), false);
  assert.equal(versionOnly('const v = "1.2.3"', 'const v = "1.3.0"'), false);
  const checks = select(
    { [module]: updated, [aws]: updated },
    [module, aws],
    [],
  );
  assert.equal(checks.stamped, 2);
  assert.deepEqual(checks.files, []);
  assert.equal(checks.typecheck.size, 0);
  assert.deepEqual(
    select({ [aws]: updated + "\nresource()" }, [aws], []).files,
    [awsTest, awsOther],
  );
  assert.deepEqual(
    select({ [module]: updated, [live]: "edit" }, [module, live], []).files,
    [live],
  );
});

test("only a passing shared test in the right file counts", () => {
  const report = (name, status, tags) =>
    liveResults(
      [
        {
          name,
          assertionResults: [{ fullName: "example", status, tags }],
        },
      ],
      new Set([live]),
      true,
    );
  assert.deepEqual(report(live, "passed", ["lifecycle"]), [
    { name: live + ": example", status: "passed" },
  ]);
  for (const result of [
    report(live, "skipped", ["lifecycle"]),
    report(live, "passed", ["paid", "lifecycle"]),
    report(live, "passed", []),
    report(unrelated, "passed", ["lifecycle"]),
  ]) {
    assert.ok(result.some((test) => test.status === "failed"));
  }
});

test("a package with blueprints of its own is checked like the other providers", () => {
  const github = module.replace("cloudflare", "github");
  const files = {
    [github]: resource.replace("cloudflare", "github"),
    "packages/github/package.json": '"@notation/blueprints-github": "^0.1.0"',
  };
  const added = [github];
  assert.equal(select(files, added).failures.length, 1);
  files[live.replace("cloudflare", "github")] = "example";
  const checks = select(files, added);
  assert.deepEqual(checks.failures, []);
  assert.deepEqual(checks.files, [live.replace("cloudflare", "github")]);
  assert.deepEqual([...checks.typecheck], ["github"]);
});

test("decisions are checked in a package that lacks its blueprints", () => {
  const github = module.replace("cloudflare", "github");
  const spec = decisions.replace("cloudflare", "github");
  const files = { [github]: resource, [spec]: "{}" };
  assert.equal(select(files).failures.length, 1);
});

test("resources of a package without blueprints aren't checked", () => {
  const std = module.replace("cloudflare", "std");
  const files = { [std]: resource, "packages/std/package.json": "{}" };
  assert.deepEqual(select(files, [std]).failures, []);
  assert.deepEqual(select(files, [std]).files, []);
});
