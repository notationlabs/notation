import { execFile } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import {
  loadBlueprint,
  type Blueprint,
} from "../../packages/codegen/src/blueprint.ts";
import { coverage } from "../../packages/codegen/src/coverage.ts";
import {
  decisions,
  type Decisions,
} from "../../packages/codegen/src/decisions.ts";
import { generate, type Plan } from "../../packages/codegen/src/draft.ts";
import { bloodCode } from "../../packages/codegen/src/generate.ts";
import { copySdk, lockPackages } from "./helpers/sdk";

// The resources in this repo don't use everything that @notation/codegen can
// write in Blood. This compiles what it writes for the other blueprints too.

const repo = join(import.meta.dirname, "../..");
const blueprints = globSync(
  "packages/cloudflare/node_modules/@notation/blueprints-cloudflare/*/*.json",
  { cwd: repo },
)
  .filter((path) => !path.endsWith("/package.json"))
  .map((path) => loadBlueprint(join(repo, path)));
const committed = globSync(
  "packages/cloudflare/src/resources/**/*.resource.json",
  { cwd: repo },
)
  .map((path) =>
    decisions.parse(JSON.parse(readFileSync(join(repo, path), "utf8"))),
  )
  .filter((spec) => spec.blood);

const blueprintOf = (spec: Decisions) =>
  blueprints.find(({ id }) => id === spec.blueprint)!;
const source = (plan: Plan) => ({ source: "a test", plan });

/** Checks the code in a copy of the Blood packages, and returns the errors. */
async function check(files: Map<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "notation-generated-"));
  try {
    await copySdk(dir);
    await writeFile(
      join(dir, "workspace.blood"),
      'Workspace { members: ["sdk", "blueprints"] }',
    );
    for (const [path, code] of files) {
      const target = join(
        dir,
        path
          .replace("blood/packages/notation", "sdk")
          .replace("blood/packages/blueprints", "blueprints"),
      );
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, code);
    }
    lockPackages(dir);
    return await promisify(execFile)("blood", ["check", "--all-errors"], {
      cwd: dir,
      maxBuffer: 1 << 26,
    }).then(
      () => "",
      (error) => `${error.stdout}${error.stderr}`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Adds an input that the calls send and return as they do `comment`. */
function addInput(
  blueprint: Blueprint,
  name: string,
  type: string,
  clear: string,
) {
  const comment = blueprint.fields.find(({ name }) => name === "comment")!;
  blueprint.fields.push({
    ...structuredClone(comment),
    name,
    type,
    clearRequest: { ...structuredClone(comment.clearRequest!), value: clear },
  });
  for (const call of blueprint.calls) {
    for (const entries of [call.sends, call.returns]) {
      const entry = entries.find(
        (entry) => "field" in entry && entry.field === "comment",
      );
      if (!entry) continue;
      const copy = JSON.stringify(entry).replaceAll("comment", name);
      entries.push(JSON.parse(copy));
    }
  }
}

test("the resources that codegen can write compile", async () => {
  const plans = committed.map((spec) => generate(blueprintOf(spec), spec).plan);
  for (const { result } of coverage()) {
    if (!result) continue;
    try {
      bloodCode([source(result.plan)], blueprints);
      plans.push(result.plan);
    } catch {
      // Codegen refuses it.
    }
  }
  expect(plans.length).toBeGreaterThan(committed.length + 25);
  expect(await check(bloodCode(plans.map(source), blueprints))).toBe("");
});

test("the values that stand for a list or a map that the app leaves out compile", async () => {
  const id = "cloudflare/tunnels/route";
  const route = structuredClone(blueprints.find((entry) => entry.id === id)!);
  addInput(route, "tags", "list<string>", "[]");
  addInput(route, "labels", "map<string, string>", "{}");
  addInput(route, "groups", "list<string>", "null");
  const plans = committed.map((spec) => {
    if (spec.blueprint !== id) return generate(blueprintOf(spec), spec).plan;
    return generate(route, {
      ...spec,
      fields: {
        ...spec.fields,
        tags: { default: ["$a"], clear: [] },
        labels: { clear: {} },
        groups: { required: true },
      },
    }).plan;
  });
  const files = bloodCode(
    plans.map(source),
    blueprints.map((entry) => (entry.id === id ? route : entry)),
  );
  expect(
    files.get(
      "blood/packages/notation/cloudflare/resources/tunnel_route.blood",
    ),
  ).toContain("blueprints.Nullable<");
  expect(await check(files)).toBe("");
});
