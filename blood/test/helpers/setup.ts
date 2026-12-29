import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    notation: string;
    clockCli: string;
    compare: string;
    sim: string;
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

/** Builds a program, unless its sources are the same as the last time. */
function build(entry: string, name: string, sources: string[], flags = [""]) {
  const program = join(out, name);
  const stamp = `${program}.sha256`;
  const wanted = hash(["workspace.blood", "package.lock", ...sources]);
  if (existsSync(program) && existsSync(stamp)) {
    if (readFileSync(stamp, "utf8") === wanted) return program;
  }
  console.log(`Building ${entry}`);
  rmSync(stamp, { force: true });
  execFileSync(
    "blood",
    ["build", entry, "-o", program, ...flags.filter(Boolean)],
    { cwd: root, stdio: ["ignore", "ignore", "inherit"] },
  );
  writeFileSync(stamp, wanted);
  return program;
}

/** Builds what the tests run. The compiler runs once at a time. */
export default function setup(project: TestProject): void {
  const typescriptCli = join(root, "packages/cli/dist/index.js");
  if (!existsSync(typescriptCli)) {
    throw new Error("Run pok build first. These tests use the TypeScript CLI.");
  }
  mkdirSync(out, { recursive: true });
  execFileSync("blood", ["pkg", "fetch"], { cwd: root, stdio: "ignore" });
  const sdk = "blood/packages/notation/**/*.blood";
  if (project.vite.config.mode === "compare") {
    project.provide(
      "compare",
      build(
        "compare.main",
        "compare",
        [sdk, "blood/packages/cli/**/*.blood", "blood/test/compare/**/*.blood"],
        ["--dev"],
      ),
    );
    return;
  }
  copyFileSync(
    join(root, "blood/notation-coordinator.mjs"),
    join(out, "notation-coordinator.mjs"),
  );
  project.provide(
    "notation",
    build("notation.cli.main", "notation", [
      sdk,
      "blood/packages/cli/**/*.blood",
    ]),
  );
  project.provide(
    "clockCli",
    build(
      "clock_cli.main",
      "clock",
      [sdk, "blood/packages/cli/**/*.blood", "blood/test/cli/**/*.blood"],
      ["--dev"],
    ),
  );
  project.provide(
    "sim",
    build("notation.sim.main", "sim", [sdk, "blood/packages/sim/**/*.blood"]),
  );
  project.provide(
    "fixture",
    build(
      "inventory.main",
      "inventory",
      [sdk, "blood/test/app/**/*.blood"],
      ["--dev"],
    ),
  );
  project.provide("typescriptCli", typescriptCli);
  project.provide(
    "curl",
    execFileSync("sh", ["-c", "command -v curl"], { encoding: "utf8" }).trim(),
  );
}
