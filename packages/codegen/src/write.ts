import * as fs from "node:fs";
import * as path from "node:path";
import { loadBlueprint, type Blueprint } from "./blueprint.ts";
import { draft, draftPaths, type Draft } from "./draft.ts";
import { isOptionalService } from "./services.ts";

/**
 * Writes the blueprint's draft into its package, unless the resource module
 * exists, so that hand edits survive. Returns the module's path from the
 * repo, and whether it was written.
 */
export function writeDraft(blueprintFile: string, repoDir: string) {
  const { packageDir, draft: result } = draftFile(blueprintFile, repoDir);
  const full = path.join(packageDir, result.path);
  const file = path.relative(repoDir, full);
  if (fs.existsSync(full)) return { packageDir, file, written: false };
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, result.code);
  return { packageDir, file, written: true };
}

/**
 * Drafts the blueprint in a file as `writeDraft` does, with the related
 * blueprints next to it and the files of its provider package in the repo,
 * without writing the draft.
 */
export function draftFile(
  blueprintFile: string,
  repoDir: string,
): { packageDir: string; draft: Draft } {
  const blueprint = loadBlueprint(blueprintFile);
  const related = new Map<string, Blueprint>();
  const fileOf = blueprintFiles(blueprintFile, blueprint);
  for (const { id } of blueprint.referencedResources) {
    const file = fileOf(id);
    if (fs.existsSync(file)) related.set(id, loadBlueprint(file));
  }

  const { packageName, service } = draftPaths(blueprint);
  const packageDir = path.join(repoDir, "packages", packageName);
  if (!fs.existsSync(packageDir)) {
    throw new Error(`The package ${packageDir} doesn't exist`);
  }

  return {
    packageDir,
    draft: draft(blueprint, {
      related,
      optional: isOptionalService(packageDir, packageName, service),
      exists: (file) => fs.existsSync(path.join(packageDir, file)),
    }),
  };
}

/**
 * The layouts that a blueprint of the id `provider/service/name` can be in.
 * They are the blueprints repo, the Cloudflare package, which ships a
 * directory for each service, and an AWS package, which ships a package for
 * each service with its blueprints flat.
 */
const layouts: ((id: Id) => string)[] = [
  (id) => `${id.provider}/${id.service}/${id.name}.json`,
  (id) => `blueprints-${id.provider}/${id.service}/${id.name}.json`,
  (id) => `blueprints-${id.provider}-${id.service}/${id.name}.json`,
];

type Id = { provider: string; service: string; name: string };

function parseId(id: string): Id {
  const [provider, ...rest] = id.split("/");
  const name = rest.pop();
  if (!provider || !name || rest.length === 0) {
    throw new Error(`The blueprint id ${id} is not provider/service/name`);
  }
  return { provider, service: rest.join("/"), name };
}

/**
 * Returns a function that gives the file of a blueprint by its id, in the
 * layout that the blueprint's file is in. The path of `file` must end in the
 * path of the blueprint's `id` in one of the layouts, or this throws.
 */
function blueprintFiles(
  file: string,
  blueprint: Blueprint,
): (id: string) => string {
  const resolved = path.resolve(file).split(path.sep).join("/");
  const id = parseId(blueprint.id);
  for (const layout of layouts) {
    const suffix = `/${layout(id)}`;
    if (!resolved.endsWith(suffix)) continue;
    const root = resolved.slice(0, -suffix.length);
    return (other) => path.join(root, layout(parseId(other)));
  }

  throw new Error(
    `${file} is not at a path that ends in ${layouts.map((layout) => layout(id)).join(", ")}`,
  );
}
