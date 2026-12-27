#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";

// Blood requires real directories inside the workspace. A package manager
// can link the installed package to a store outside it.
const sdk = ".notation/sdk";
mkdirSync(".notation", { recursive: true });
const temp = mkdtempSync(".notation/tools-");
const next = join(temp, "sdk");
function blood(...args) {
  execFileSync("blood", args, {
    cwd: next,
    stdio: "inherit",
  });
}

try {
  if (existsSync(sdk)) {
    const installed = JSON.parse(
      readFileSync(join(sdk, "package.json"), "utf8"),
    );
    if (installed.name !== "@notation/blood") {
      throw new Error(`Cannot replace ${sdk}. It belongs to another package.`);
    }
  }
  mkdirSync(join(next, "bin"), { recursive: true });
  for (const name of [
    "package.json",
    "workspace.blood",
    "package.lock",
    "packages",
  ]) {
    cpSync(join(import.meta.dirname, name), join(next, name), {
      recursive: true,
      filter: (file) =>
        !basename(file).startsWith(".") && !file.endsWith("_tests.blood"),
    });
  }
  // `notation` joins the app's workspace, which would otherwise have to lock
  // the packages that only the SDK's own tests use.
  const manifest = join(next, "packages/notation/package.blood");
  writeFileSync(
    manifest,
    readFileSync(manifest, "utf8").replace(/^ *test_deps:.*\n/m, ""),
  );
  blood("pkg", "fetch");
  blood("build", "notation.cli.main", "-o", "bin/notation");
  blood("build", "notation.sim.main", "-o", "bin/sim");

  // Keep the previous tools usable if either build fails.
  const old = join(temp, "old");
  if (existsSync(sdk)) renameSync(sdk, old);
  try {
    renameSync(next, sdk);
  } catch (error) {
    if (existsSync(old)) renameSync(old, sdk);
    throw error;
  }
} finally {
  if (existsSync(sdk) || !existsSync(join(temp, "old"))) {
    rmSync(temp, { recursive: true, force: true });
  }
}
