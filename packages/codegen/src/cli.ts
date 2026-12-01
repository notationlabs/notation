#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { writeDraft } from "./write.ts";

const [blueprintFile] = process.argv.slice(2);
if (!blueprintFile) {
  console.error(
    "Usage: notation-codegen <blueprint file>\n\nDrafts the resource of the blueprint into its provider package. Writes only the files that don't exist, then typechecks the package. The draft is a start: finish it by hand.",
  );
  process.exit(1);
}

const repoDir = fileURLToPath(new URL("../../../", import.meta.url));
const { packageDir, written, skipped } = writeDraft(blueprintFile, repoDir);

for (const file of written) console.log(`wrote ${file}`);
for (const file of skipped) console.log(`skipped ${file}, which exists`);
if (written.length === 0) process.exit(0);

execFileSync(
  "npx",
  ["prettier", "--write", ...written.map((file) => path.join(repoDir, file))],
  { cwd: repoDir, stdio: "ignore" },
);

try {
  execFileSync("npx", ["tsc", "--noEmit", "-p", "."], {
    cwd: packageDir,
    stdio: "pipe",
  });
  console.log("The package typechecks.");
} catch (error) {
  const output = String((error as { stdout?: Buffer }).stdout ?? "");
  console.log(`The package doesn't typecheck:\n${output}`);
  process.exit(2);
}
