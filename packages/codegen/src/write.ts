import * as fs from "node:fs";
import * as path from "node:path";
import { loadBlueprint, type Blueprint } from "./blueprint.ts";
import { draft, draftPaths, type Draft } from "./draft.ts";

/**
 * Writes the blueprint's draft into its package, unless the resource module
 * exists, so that hand edits survive. Returns the module's path from the
 * repo, and whether it was written.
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
    related,
    existing: (file) => {
      const full = path.join(packageDir, file);
      return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : undefined;
    },
  });

  const full = path.join(packageDir, result.path);
  const file = path.relative(repoDir, full);
  if (fs.existsSync(full)) return { packageDir, file, written: false };
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, result.code);
  return { packageDir, file, written: true };
}

// Returns the directory that the blueprint's id is relative to. A related
// blueprint is at its id in this directory.
function blueprintsDirOf(file: string, blueprint: Blueprint): string {
  const resolved = path.resolve(file);
  const suffix = `${blueprint.id}.json`;

  if (!resolved.endsWith(suffix)) {
    throw new Error(`${file} is not at a path that ends in ${suffix}`);
  }

  return resolved.slice(0, -suffix.length);
}
