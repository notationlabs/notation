import * as fs from "node:fs";
import * as path from "node:path";
import { loadBlueprint, type Blueprint } from "./blueprint.ts";
import { draft, draftPaths, type Draft } from "./draft.ts";

const templatesDir = new URL("../templates/", import.meta.url);

/**
 * Drafts the resource of the blueprint file into its package in `repoDir`.
 * Returns the files written and the files skipped because they exist, by
 * their path in the repo.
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
    templates: {
      operation: fs.readFileSync(new URL("operation.ts", templatesDir), "utf8"),
      operationTest: fs.readFileSync(
        new URL("operation.test.ts", templatesDir),
        "utf8",
      ),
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

// A blueprint's file is at `<blueprints dir>/<id>.json`.
function blueprintsDirOf(file: string, blueprint: Blueprint): string {
  const resolved = path.resolve(file);
  const suffix = `${blueprint.id}.json`;

  if (!resolved.endsWith(suffix)) {
    throw new Error(`${file} is not at a path that ends in ${suffix}`);
  }

  return resolved.slice(0, -suffix.length);
}
