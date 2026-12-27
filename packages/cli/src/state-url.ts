import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { type ESTree, parseSync } from "rolldown/utils";

function properties(node: ESTree.Node | undefined) {
  if (node?.type !== "ObjectExpression") return;
  const fields = new Map<string, ESTree.ObjectProperty>();

  for (const prop of node.properties) {
    if (
      prop.type !== "Property" ||
      prop.computed ||
      prop.kind !== "init" ||
      prop.method
    ) {
      return;
    }

    const key =
      prop.key.type === "Identifier"
        ? prop.key.name
        : prop.key.type === "Literal"
          ? prop.key.value
          : undefined;
    if (typeof key !== "string" || fields.has(key)) return;

    fields.set(key, prop);
  }
  return fields;
}

function insertUrl(
  file: string,
  source: string,
  storeName: string,
  url: string,
) {
  const parsed = parseSync(file, source, {
    sourceType: "module",
    showSemanticErrors: true,
  });

  if (parsed.errors.length) return;

  const namespaces = new Set<string>();
  const stores = new Set<string>();
  const wrappers = new Set<string>();
  let config: ESTree.Node | undefined;

  for (const node of parsed.program.body) {
    if (node.type === "ExportDefaultDeclaration") {
      if (config) return;
      config = node.declaration;
    }

    if (node.type !== "ImportDeclaration" || node.importKind === "type") {
      continue;
    }

    const services = node.source.value.endsWith("/services");

    for (const spec of node.specifiers) {
      const local = spec.local.name;

      if (spec.type === "ImportNamespaceSpecifier" && services) {
        namespaces.add(local);
      }

      if (
        spec.type !== "ImportSpecifier" ||
        spec.importKind === "type" ||
        spec.imported.type !== "Identifier"
      ) {
        continue;
      }

      if (
        ["@notation/core/config", "@notation/core"].includes(
          node.source.value,
        ) &&
        spec.imported.name === "defineConfig"
      ) {
        wrappers.add(local);
      }

      if (services && spec.imported.name === "stateStore") {
        stores.add(local);
      }
    }
  }

  if (
    config?.type === "CallExpression" &&
    config.callee.type === "Identifier" &&
    wrappers.has(config.callee.name) &&
    config.arguments.length === 1
  ) {
    config = config.arguments[0];
  }
  const state = properties(config)?.get("state")?.value;
  if (state?.type !== "CallExpression" || state.arguments.length !== 1) return;
  const callee = state.callee;
  const direct = callee.type === "Identifier" && stores.has(callee.name);
  const member =
    callee.type === "MemberExpression" &&
    !callee.computed &&
    callee.object.type === "Identifier" &&
    namespaces.has(callee.object.name) &&
    callee.property.type === "Identifier" &&
    callee.property.name === "stateStore";
  if (!direct && !member) return;
  const options = properties(state.arguments[0]);
  const name = options?.get("name");

  if (
    options?.has("url") ||
    name?.value.type !== "Literal" ||
    name.value.value !== storeName
  ) {
    return;
  }

  const indent = source.slice(0, name.start).match(/\r?\n[ \t]*$/)?.[0] ?? " ";
  return (
    source.slice(0, name.end) +
    `,${indent}url: ${JSON.stringify(url)}` +
    source.slice(name.end)
  );
}

function bloodTokens(source: string) {
  if (/\/\*|"""|r#+"|\$\{/.test(source)) return;
  return [
    ...source.matchAll(/\/\/[^\r\n]*|"(?:\\.|[^"\\\r\n])*"|[\w]+|[^\s]/g),
  ].filter(([text]) => !text.startsWith("//"));
}

// Keep credentials and the database relative to package.blood. Only the
// source edit belongs under src, which can exclude pnpm's symlinks.
export function bloodStateFile(file: string, manifest: string) {
  const tokens = bloodTokens(manifest);
  if (!tokens) return;
  const fields = tokens.flatMap(([text], i) => (text === "src" ? [i] : []));
  const [at] = fields;
  let dir = dirname(file);
  if (fields.length) {
    if (fields.length !== 1 || tokens[at + 1]?.[0] !== ":") return;
    const src = tokens[at + 2]?.[0].match(/^"([^"\\$]+)"$/)?.[1];
    if (!src) return;
    for (const part of src.split("/")) {
      if (!part || part === ".." || part.includes(":")) return;
      dir = join(dir, part);
      // Do not follow a source directory symlink to edit another project.
      if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
    }
  }
  return join(dir, "main.blood");
}

// Blood config can be arbitrary code. Only pin a single SharedState literal
// whose name is the first field. Leave computed and ambiguous stores alone.
function insertBloodUrl(source: string, name: string, url: string) {
  const tokens = bloodTokens(source);
  if (!tokens) return;
  const at = tokens.findIndex(([text]) => text === "SharedState");
  if (
    at < 2 ||
    tokens[at - 2][0] !== "notation" ||
    tokens[at - 1][0] !== "." ||
    tokens[at + 1]?.[0] !== "{" ||
    tokens[at + 2]?.[0] !== "name" ||
    tokens[at + 3]?.[0] !== ":" ||
    tokens[at + 4]?.[0] !== JSON.stringify(name) ||
    tokens[at + 5]?.[0] !== "," ||
    tokens.slice(at + 1).some(([text]) => text === "SharedState")
  ) {
    return;
  }

  let depth = 0;
  for (let i = at + 1; i < tokens.length; i++) {
    const text = tokens[i][0];
    if (text === "{") depth++;
    if (depth === 1 && text === "url") return;
    if (text === "}" && --depth === 0) {
      const start = tokens[at + 2].index;
      const end = tokens[at + 4].index + tokens[at + 4][0].length;
      const indent = source.slice(0, start).match(/\r?\n[ \t]*$/)?.[0] ?? " ";
      return (
        source.slice(0, end) +
        `,${indent}url: ${JSON.stringify(url)}` +
        source.slice(end)
      );
    }
  }
}

function git(file: string, ...args: string[]) {
  return spawnSync("git", ["--literal-pathspecs", ...args], {
    cwd: dirname(file),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function commitBase(file: string, expectedStatus: string) {
  const dir = git(file, "rev-parse", "--absolute-git-dir");
  if (dir.status !== 0) return;
  const markers = [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "rebase-merge",
    "rebase-apply",
    "BISECT_START",
    "sequencer",
    "index.lock",
  ];
  if (
    markers.some((marker) => existsSync(join(dir.stdout.trimEnd(), marker)))
  ) {
    return;
  }

  const path = basename(file);
  const tracked = git(file, "ls-files", "-v", "-z", "--", path);
  if (tracked.status !== 0 || tracked.stdout !== `H ${path}\0`) return;
  const status = git(file, "status", "--porcelain=v1", "-z", "--", path);
  if (status.status !== 0 || status.stdout.slice(0, 2) !== expectedStatus) {
    return;
  }

  const head = git(file, "rev-parse", "HEAD");
  if (head.status === 0) return head.stdout;
}

async function offerCommit(
  file: string,
  updated: string,
  base: string,
  mode: number,
) {
  const path = basename(file);
  const unchanged = () =>
    commitBase(file, " M") === base &&
    lstatSync(file).mode === mode &&
    readFileSync(file, "utf8") === updated;
  if (!unchanged()) return;
  const diff = git(file, "diff", "--no-ext-diff", "--no-textconv", "--", path);
  if (diff.status !== 0 || !diff.stdout) return;
  process.stderr.write(diff.stdout);
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const controller = new AbortController();
  rl.once("close", () => controller.abort());
  const { signal } = controller;
  try {
    const answer = await rl.question(`Commit ${path}? [y/N] `, { signal });
    if (!/^y(es)?$/i.test(answer.trim())) return;
    const response = rl.question("Edit commit message", { signal });
    rl.write(" chore: save state store URL");
    const message = (await response).trim();
    if (!message) return;
    if (!unchanged()) {
      console.error("The config or Git state changed. Skipping commit.");
      return;
    }
    const result = git(file, "commit", "--only", "-m", message, "--", path);

    if (result.status !== 0) {
      console.error(
        `Couldn't commit ${path}: ${(result.stderr || result.stdout || result.error?.message)?.trim()}`,
      );
    } else {
      console.error(`Committed ${path}.`);
    }
  } finally {
    rl.close();
  }
}

export async function saveStateUrl(
  file: string,
  original: string,
  { name, url }: { name: string; url: string },
  interactive: boolean,
): Promise<void> {
  const blood = file.endsWith(".blood");
  const manual = () =>
    console.error(
      `Add url: ${JSON.stringify(url)} to the ${blood ? "SharedState" : "stateStore options"} in ${file} manually.`,
    );
  let updated: string | undefined;
  let base: string | undefined;
  let mode: number;
  try {
    updated = blood
      ? insertBloodUrl(original, name, url)
      : insertUrl(file, original, name, url);
    if (!updated) return manual();
    if (interactive) base = commitBase(file, "");
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) return manual();
    mode = stat.mode;
    const temp = join(dirname(file), `.${randomUUID()}.tmp`);
    try {
      writeFileSync(temp, updated, { flag: "wx", mode: stat.mode });
      if (!readFileSync(file).equals(Buffer.from(original))) return manual();
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
  } catch {
    return manual();
  }
  console.error(`Saved url: ${JSON.stringify(url)} in ${file}.`);
  if (base) {
    try {
      await offerCommit(file, updated, base, mode);
    } catch {
      console.error("Skipping commit.");
    }
  }
}
