#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { checkGenerated, generateFile } from "./generate.ts";
import { writeDraft } from "./write.ts";

const [action, file] = process.argv.slice(2);
const repoDir = fileURLToPath(new URL("../../../", import.meta.url));
if (action === "check") {
  if (file) {
    await generateFile(repoDir, file, true);
  } else {
    await checkGenerated(repoDir);
  }
  process.exit(0);
}
if (!action || (action === "generate" && !file)) {
  console.error(
    "Usage: notation-codegen generate <module.resource.json> | check [module.resource.json] | <blueprint file for a hand-written draft>",
  );
  process.exit(1);
}

let packageDir: string;
if (action === "generate") {
  const result = await generateFile(repoDir, file!, false);
  packageDir = result.packageDir;
  for (const path of result.blood) console.log(`updated ${path}`);
  if (result.versionOnly && !result.blood.length) {
    console.log("Only the followed blueprint version changed.");
    process.exit(0);
  }
  if (result.changed) console.log(`wrote ${result.target}`);
  else if (!result.blood.length) console.log("Already up to date.");
} else {
  const result = writeDraft(action, repoDir);
  packageDir = result.packageDir;
  if (!result.written) {
    console.log(`skipped ${result.file}, which exists`);
    process.exit(0);
  }
  console.log(`wrote ${result.file}`);
  execFileSync(
    "npx",
    ["prettier", "--write", path.join(repoDir, result.file)],
    {
      cwd: repoDir,
      stdio: "ignore",
    },
  );
}

try {
  execFileSync(
    path.join(repoDir, "node_modules/.bin/tsc"),
    ["--noEmit", "-p", "."],
    {
      cwd: packageDir,
      stdio: "pipe",
    },
  );
  console.log("The package typechecks.");
} catch (error) {
  const output = String((error as { stdout?: Buffer }).stdout ?? "");
  console.log(`The package doesn't typecheck:\n${output}`);
  process.exit(2);
}
