#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { FieldIndex, loadBlueprint, type Blueprint } from "./blueprint.ts";
import { checkOwnership, generateResource } from "./generate.ts";
import type { CodegenConfig, ResourceMapping } from "./mapping.ts";

const [packageArg, blueprintsArg] = process.argv.slice(2);
if (!packageArg || !blueprintsArg) {
  console.error(
    "Usage: notation-codegen <provider package> <blueprints repo>\n\nGenerates a resource from each src/**/*.mapping.ts of the package, into a generated directory next to the mapping. Prints `done`, or prints `task: ...` and exits with 2 when the mappings or the package need a change.",
  );
  process.exit(1);
}
const packageDir = path.resolve(packageArg);
const blueprintsDir = path.resolve(blueprintsArg);

function task(text: string): never {
  console.log(`task: ${text}`);
  process.exit(2);
}

const config: CodegenConfig = (
  await import(pathToFileURL(path.join(packageDir, "codegen.config.ts")).href)
).default;

type Found = { file: string; mapping: ResourceMapping };
const found: Found[] = [];
for (const file of fs.globSync("src/**/*.mapping.ts", { cwd: packageDir })) {
  const absolute = path.join(packageDir, file);
  found.push({
    file,
    mapping: (await import(pathToFileURL(absolute).href)).default,
  });
}
if (found.length === 0) task(`write a mapping in ${packageDir}/src`);

// Each directory of mappings gets one generated directory, which also holds
// a coverage report per blueprint.
const outDirOf = (entry: Found) =>
  path.join(packageDir, path.dirname(entry.file), "generated");
const files = new Map<string, Record<string, string>>();
const filesOf = (dir: string) => {
  if (!files.has(dir)) files.set(dir, {});
  return files.get(dir)!;
};

// 1. Every field of each blueprint is owned by one resource, or excluded.
const blueprints = new Map<string, Blueprint>();
const coverage = new Map<string, string[]>();
for (const file of new Set(found.map((entry) => entry.mapping.blueprint))) {
  const blueprint = loadBlueprint(path.join(blueprintsDir, "blueprints", file));
  blueprints.set(file, blueprint);
  const owners = found.filter((entry) => entry.mapping.blueprint === file);
  const lines = [`# ${blueprint.id} ${blueprint.version}`, ""];
  try {
    const ownership = checkOwnership(
      new FieldIndex(blueprint),
      owners.map((entry) => entry.mapping),
    );
    lines.push("| Field | Use |", "| --- | --- |");
    for (const [field, { owner, excluded }] of ownership) {
      const text = owner
        ? `owned by ${owner}`
        : `excluded by ${excluded.join("; ")}`;
      lines.push(`| ${field} | ${text.replace(/\|/g, "\\|")} |`);
    }
    lines.push("");
  } catch (error) {
    task(
      `fix the mappings of ${file} (${owners.map((entry) => entry.file).join(", ")}): ${(error as Error).message}`,
    );
  }
  coverage.set(file, lines);
}

// 2. Each resource's mapping decides every field of its root, and every
// error of its operations.
for (const entry of found) {
  const { mapping } = entry;
  try {
    const generated = generateResource(
      mapping,
      blueprints.get(mapping.blueprint)!,
      config,
      found.map((other) => other.mapping),
    );
    Object.assign(filesOf(outDirOf(entry)), generated.files);
    const lines = coverage.get(mapping.blueprint)!;
    lines.push(`## ${mapping.name}`, "");
    if (generated.unchecked.length > 0) {
      lines.push("Not checked by the schema:", "");
      for (const line of generated.unchecked) lines.push(`- ${line}`);
      lines.push("");
    }
    lines.push("How the resource is made:", "");
    for (const line of generated.report) lines.push(`- ${line}`);
    lines.push("");
  } catch (error) {
    task(`fix the mapping in ${entry.file}: ${(error as Error).message}`);
  }
}
for (const [file, lines] of coverage) {
  const entry = found.find((entry) => entry.mapping.blueprint === file)!;
  const name = `${path.basename(file, ".json")}.coverage.md`;
  filesOf(outDirOf(entry))[name] = lines.join("\n");
}

// 3. Writes the generated directories.
for (const [dir, contents] of files) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, code] of Object.entries(contents)) {
    fs.writeFileSync(path.join(dir, name), code);
  }
}
execFileSync("npx", ["prettier", "--write", ...files.keys()], {
  cwd: packageDir,
  stdio: "ignore",
});

// 4. The package typechecks, and the tests of its generated resources pass.
// Vitest runs from the repo root, where its config is.
const repoDir = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  cwd: packageDir,
  encoding: "utf8",
}).trim();
const tests = config.tests.map((test) =>
  path.relative(repoDir, path.join(packageDir, test)),
);
const checks: [string, string, string[]][] = [
  ["typecheck", packageDir, ["tsc", "--noEmit", "-p", "."]],
  ["test", repoDir, ["vitest", "run", ...tests]],
];
for (const [label, cwd, args] of checks) {
  try {
    execFileSync("npx", args, { cwd, stdio: "pipe" });
  } catch (error) {
    const output = String((error as { stdout?: Buffer }).stdout ?? "");
    task(
      `fix the ${label} failure:\n${output.split("\n").slice(-40).join("\n")}`,
    );
  }
}

console.log("done");
