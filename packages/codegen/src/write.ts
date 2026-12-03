import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { loadBlueprint, type Blueprint } from "./blueprint.ts";
import { draft, draftPaths, type AwsSdk, type Draft } from "./draft.ts";

/**
 * Writes the blueprint's draft into its package, and skips the files that
 * exist, so that hand edits survive. Returns the paths written and skipped.
 */
export function writeDraft(blueprintFile: string, repoDir: string) {
  const blueprint = loadBlueprint(blueprintFile);
  const related = new Map<string, Blueprint>();
  const blueprintsDir = blueprintsDirOf(blueprintFile, blueprint);
  for (const { id } of blueprint.related) {
    const file = path.join(blueprintsDir, `${id}.json`);
    if (fs.existsSync(file)) related.set(id, loadBlueprint(file));
  }

  const packageDir = path.join(
    repoDir,
    "packages",
    draftPaths(blueprint).packageName,
  );
  if (!fs.existsSync(packageDir)) {
    throw new Error(`The package ${packageDir} doesn't exist`);
  }

  const result: Draft = draft(blueprint, {
    aws:
      blueprint.provider === "AWS"
        ? findAwsSdk(packageDir, blueprint)
        : undefined,
    related,
    existing: (file) => {
      const full = path.join(packageDir, file);
      return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : undefined;
    },
  });

  const written: string[] = [];
  const skipped: string[] = [];
  for (const [file, code] of result.files) {
    const full = path.join(packageDir, file);
    const relative = path.relative(repoDir, full);
    if (fs.existsSync(full)) {
      skipped.push(relative);
      continue;
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, code);
    written.push(relative);
  }

  return { packageDir, written, skipped };
}

const CLIENT_MODULE = "src/resources/utils/aws-clients";

/**
 * Finds the AWS SDK package of the blueprint's service among the package's
 * dependencies: the one with a command for each call of the blueprint. Then
 * finds the function of the package's client module that constructs the
 * SDK's client.
 */
export function findAwsSdk(packageDir: string, blueprint: Blueprint): AwsSdk {
  const require = createRequire(path.join(packageDir, "package.json"));
  const { dependencies = {} } = require("./package.json") as {
    dependencies?: Record<string, string>;
  };
  const commands = blueprint.calls.map((call) => `${call.name}Command`);
  const found = Object.keys(dependencies)
    .filter((name) => name.startsWith("@aws-sdk/client-"))
    .map((name) => ({ name, sdk: require(name) as Record<string, unknown> }))
    .filter(({ sdk }) => commands.every((command) => command in sdk));
  if (found.length !== 1) {
    throw new Error(
      found.length === 0
        ? `No @aws-sdk/client-* dependency of ${packageDir} has the commands of ${blueprint.id}. Add the SDK package of ${blueprint.service} to the package's dependencies.`
        : `The commands of ${blueprint.id} are in more than one SDK package: ${found.map(({ name }) => name).join(", ")}`,
    );
  }
  const [{ name: sdkPackage, sdk }] = found as [(typeof found)[number]];

  const clientClass = Object.keys(sdk).find((name) =>
    /^[A-Z]\w*Client$/.test(name),
  );
  const file = path.join(packageDir, `${CLIENT_MODULE}.ts`);
  const code = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const client = new RegExp(
    `export const (\\w+) = lazy\\(\\s*\\(\\) => new ${clientClass}\\(`,
  ).exec(code)?.[1];
  if (!clientClass || !client) {
    throw new Error(
      `${CLIENT_MODULE}.ts exports no client of ${sdkPackage}. Add one, as the module does for the other services.`,
    );
  }
  return { sdkPackage, client, clientModule: CLIENT_MODULE };
}

// Related blueprints are found by id in this directory.
function blueprintsDirOf(file: string, blueprint: Blueprint): string {
  const resolved = path.resolve(file);
  const suffix = `${blueprint.id}.json`;

  if (!resolved.endsWith(suffix)) {
    throw new Error(`${file} is not at a path that ends in ${suffix}`);
  }

  return resolved.slice(0, -suffix.length);
}
