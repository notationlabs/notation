import { match } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    notation: string;
    clockCli: string;
    compare: string;
    fixture: string;
    curl: string;
    typescriptCli: string;
  }
}

const root = join(import.meta.dirname, "../../..");
const out = join(root, "blood/.out/test");

function hash(patterns: string[]): string {
  const sum = createHash("sha256").update(
    execFileSync("blood", ["--version"], { encoding: "utf8" }),
  );
  for (const file of globSync(patterns, { cwd: root }).sort()) {
    if (file.includes(".notation") || file.endsWith("_tests.blood")) continue;
    sum.update(file).update(readFileSync(join(root, file)));
  }
  return sum.digest("hex");
}

/** Commits the Blood files of this checkout, edits included, to a repository of their own. */
function repository(dir: string): string {
  const repo = join(dir, "repo");
  for (const path of [
    "workspace.blood",
    "package.lock",
    "blood/packages",
    "blood/examples",
    "blood/notation-coordinator.mjs",
  ]) {
    cpSync(join(root, path), join(repo, path), {
      recursive: true,
      filter: (file) => !/^\.(blood|notation|out)$/.test(basename(file)),
    });
  }
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: repo,
      stdio: ["ignore", "ignore", "inherit"],
    });
  git("init", "--initial-branch=main");
  git("add", ".");
  git(
    ...["-c", "user.name=test", "-c", "user.email=test@example.com"],
    ...["-c", "commit.gpgsign=false", "commit", "--message", "Test"],
  );
  git("tag", "v0.0.1");
  return `file://${repo}`;
}

/** Runs the installer once for the starter, simulator and CLI tests. */
function install(): string {
  const home = join(out, "release");
  const program = join(home, "bin/notation");
  const stamp = join(home, "installed.sha256");
  const wanted = hash([
    "workspace.blood",
    "package.lock",
    "blood/install.sh",
    "blood/packages/**/*.blood",
    "blood/examples/**/*.blood",
    "blood/notation-coordinator.mjs",
  ]);
  if (
    existsSync(program) &&
    existsSync(stamp) &&
    readFileSync(stamp, "utf8") === wanted
  ) {
    return program;
  }

  console.log("Installing notation and sim from the local release");
  rmSync(home, { recursive: true, force: true });
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(AWS|CLOUDFLARE|NOTATION)_/.test(name),
    ),
  );
  const log = execFileSync("sh", [join(root, "blood/install.sh")], {
    env: {
      ...env,
      NOTATION_HOME: home,
      NOTATION_REPO: repository(home),
      BLOOD_PKG_ALLOW_LOCAL: "1",
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  match(log, /Building notation from v0.0.1[\s\S]*Building sim from v0.0.1/);
  writeFileSync(stamp, wanted);
  return program;
}

/** Builds a program, unless its sources are the same as the last time. */
function build(entry: string, name: string, sources: string[]) {
  const program = join(out, name);
  const stamp = `${program}.sha256`;
  const wanted = hash(["workspace.blood", "package.lock", ...sources]);
  if (existsSync(program) && existsSync(stamp)) {
    if (readFileSync(stamp, "utf8") === wanted) return program;
  }
  console.log(`Building ${entry}`);
  rmSync(stamp, { force: true });
  execFileSync("blood", ["build", entry, "-o", program, "--dev"], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
  });
  writeFileSync(stamp, wanted);
  return program;
}

const sdk = "blood/packages/{notation,blueprints}/**/*.blood";
const cli = [sdk, "blood/packages/cli/**/*.blood"];

/** Provides what needs no Blood build. */
function prepare(project: TestProject): void {
  const typescriptCli = join(root, "packages/cli/dist/index.js");
  if (!existsSync(typescriptCli)) {
    throw new Error("Run pok build first. These tests use the TypeScript CLI.");
  }
  mkdirSync(out, { recursive: true });
  execFileSync("blood", ["pkg", "fetch"], { cwd: root, stdio: "ignore" });
  project.provide("typescriptCli", typescriptCli);
  project.provide(
    "curl",
    execFileSync("sh", ["-c", "command -v curl"], { encoding: "utf8" }).trim(),
  );
}

function buildFixture(project: TestProject): void {
  project.provide(
    "fixture",
    build("inventory.main", "inventory", [sdk, "blood/test/app/**/*.blood"]),
  );
}

/** Builds only what the live cases and their rehearsal run. */
export function setupLive(project: TestProject): void {
  prepare(project);
  // The CLI reads the coordinator beside its binary.
  copyFileSync(
    join(root, "blood/notation-coordinator.mjs"),
    join(out, "notation-coordinator.mjs"),
  );
  project.provide("notation", build("notation.cli.main", "notation", cli));
  buildFixture(project);
}

/** Builds what the tests run. The compiler runs once at a time. */
export default function setup(project: TestProject): void {
  prepare(project);
  if (project.vite.config.mode === "compare") {
    const compare = build("compare.main", "compare", [
      ...cli,
      "blood/test/compare/**/*.blood",
    ]);
    project.provide("compare", compare);
    project.provide("notation", compare);
    return;
  }
  const notation = install();
  project.provide("notation", notation);
  // The CLI with the test clock also reads the coordinator beside its binary.
  copyFileSync(
    join(dirname(notation), "notation-coordinator.mjs"),
    join(out, "notation-coordinator.mjs"),
  );
  project.provide(
    "clockCli",
    build("clock_cli.main", "clock", [...cli, "blood/test/cli/**/*.blood"]),
  );
  buildFixture(project);
}
