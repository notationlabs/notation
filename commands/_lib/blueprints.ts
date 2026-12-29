import { execFile, execFileSync } from "node:child_process";
import { existsSync, globSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { viewBlueprint } from "@notation/blueprints-viewer";

const exec = promisify(execFile);

const BLUEPRINTS_REPO = "https://github.com/notationlabs/blueprints";

/**
 * Returns the file of the blueprint that the provider package has installed,
 * so that the text describes the client that the resource calls.
 */
export function installedBlueprint(id: string) {
  const [provider = "", service = "", name = "", ...rest] = id.split("/");
  const scope = path.join("packages", provider, "node_modules/@notation");
  const dir =
    provider === "aws"
      ? path.join(scope, `blueprints-aws-${service}`)
      : path.join(scope, `blueprints-${provider}`, service);
  const file = path.join(dir, `${name}.json`);
  if (name && !rest.length && existsSync(file)) return file;
  const names = existsSync(dir)
    ? readdirSync(dir)
        .filter((entry) => entry.endsWith(".json") && entry !== "package.json")
        .map((entry) => `${provider}/${service}/${path.parse(entry).name}`)
    : [];
  throw new Error(
    `No blueprint ${id} is installed. ` +
      (names.length
        ? `Choose from: ${names.join(", ")}`
        : "Give an ID such as cloudflare/r2/bucket, and check that the provider package depends on the service's blueprints."),
  );
}

export type FollowedBlueprint = {
  id: string;
  /** The version that the doc comments of the resources name. */
  followed: string;
  installed: string;
  /** The modules of the resources that follow the blueprint. */
  files: string[];
};

/**
 * Lists each blueprint version that a doc comment of a resource names, in the
 * working tree or in the commit `base`.
 */
export function followedBlueprints(base?: string): FollowedBlueprint[] {
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8", maxBuffer: 2 ** 28 });
  const files = base
    ? git("ls-tree", "-r", "--name-only", base, "packages")
        .split("\n")
        .filter((file) =>
          /^packages\/[^/]+\/src\/resources\/.+\.ts$/.test(file),
        )
    : globSync("packages/*/src/resources/**/*.ts").sort();
  const found = new Map<string, FollowedBlueprint>();
  for (const file of files) {
    // Joins the lines of a comment, because a line can end inside the phrase.
    const source = base
      ? git("show", `${base}:${file}`)
      : readFileSync(file, "utf8");
    const text = source.replace(/\n\s*(\/\/|\*) ?/g, " ");
    for (const [, id, followed] of text.matchAll(
      /`((?:aws|cloudflare)\/[\w/-]+)`,? at version\s+(\d+\.\d+\.\d+)/g,
    )) {
      const key = `${id}@${followed}`;
      const { version } = JSON.parse(
        readFileSync(installedBlueprint(id), "utf8"),
      );
      const entry = found.get(key) ?? {
        id,
        followed,
        installed: version,
        files: [],
      };
      if (!entry.files.includes(file)) entry.files.push(file);
      found.set(key, entry);
    }
  }
  return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** Clones the history of the blueprints, without the files, for `task`. */
export async function withBlueprintHistory<T>(
  task: (repo: string) => Promise<T>,
): Promise<T> {
  const repo = await mkdtemp(path.join(tmpdir(), "blueprints-"));
  try {
    await exec("git", [
      "clone",
      "--quiet",
      "--bare",
      "--filter=blob:none",
      BLUEPRINTS_REPO,
      repo,
    ]);
    return await task(repo);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}

async function blueprintAt(repo: string, id: string, version: string) {
  const git = async (...args: string[]) =>
    (await exec("git", ["-C", repo, ...args], { maxBuffer: 2 ** 28 })).stdout;
  const file = `blueprints/${id}.json`;
  const commits = await git("log", "--format=%H", "--", file);
  for (const commit of commits.trim().split("\n").filter(Boolean)) {
    // A commit that deleted the file doesn't have it.
    const json = await git("show", `${commit}:${file}`).catch(() => undefined);
    const blueprint = json && JSON.parse(json);
    if (blueprint?.version === version) return blueprint;
  }
  throw new Error(`${BLUEPRINTS_REPO} has no version ${version} of ${id}.`);
}

/**
 * Returns the lines of the facts that differ between the followed and the
 * installed version, each below the lines that it is nested in. Returns
 * `undefined` when the viewer can't show the followed version, because its
 * JSON has an older format.
 */
export async function changedFacts(
  repo: string,
  { id, followed }: FollowedBlueprint,
): Promise<string | undefined> {
  const before = await blueprintAt(repo, id, followed);
  const after = JSON.parse(readFileSync(installedBlueprint(id), "utf8"));
  let old: string;
  try {
    old = viewBlueprint(before, { facts: true });
  } catch {
    return undefined;
  }
  const dir = await mkdtemp(path.join(tmpdir(), "facts-"));
  try {
    const files = [path.join(dir, "before"), path.join(dir, "after")];
    await writeFile(files[0], `${old}\n`);
    await writeFile(files[1], `${viewBlueprint(after, { facts: true })}\n`);
    // `git diff` exits with 1 when the files differ.
    const diff = await exec(
      "git",
      ["diff", "--no-index", "--no-color", "-U1000000", ...files],
      { maxBuffer: 2 ** 28 },
    ).then(
      ({ stdout }) => stdout,
      (error) => {
        if (error.code === 1) return error.stdout as string;
        throw error;
      },
    );
    return withParents(
      diff
        .slice(diff.indexOf("\n@@") + 1)
        .split("\n")
        .slice(1),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Keeps the changed lines of a diff, and the lines that they are nested in. */
function withParents(diff: string[]): string {
  const kept: string[] = [];
  const parents: { indent: number; line: string; shown: boolean }[] = [];
  for (const line of diff) {
    const text = line.slice(1);
    if (!text.trim()) continue;
    const indent = text.search(/\S/);
    const changed = line[0] !== " ";
    while (parents.length && parents.at(-1)!.indent >= indent) parents.pop();
    if (changed) {
      for (const parent of parents) {
        if (!parent.shown) kept.push(parent.line);
        parent.shown = true;
      }
      kept.push(line);
    }
    // A removed line can't be the parent of a line that comes after it.
    if (line[0] !== "-") parents.push({ indent, line, shown: changed });
  }
  return kept.join("\n");
}
