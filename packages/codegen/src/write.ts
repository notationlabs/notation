import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { loadBlueprint, type Blueprint } from "./blueprint.ts";
import { draft, draftPaths, type Draft } from "./draft.ts";
import type { DialectFacts } from "./facts.ts";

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
    dialect: loadDialect(packageDir),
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

/**
 * Reads the dialect facts that the package exports from `src/api/dialect.ts`.
 * tsc in the package checks the facts, so they are not checked here.
 */
export function loadDialect(packageDir: string): DialectFacts {
  const file = path.resolve(packageDir, "src/api/dialect.ts");
  if (!fs.existsSync(file)) {
    throw new Error(
      `The package ${packageDir} has no src/api/dialect.ts, which tells the generator how to draft into the package`,
    );
  }
  // The file has only type imports, which Node removes, so Node loads it
  // without the package's `src/` path alias.
  const { dialect } = createRequire(import.meta.url)(file);
  if (dialect === undefined) {
    throw new Error(`${file} doesn't export dialect`);
  }
  return dialect;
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
