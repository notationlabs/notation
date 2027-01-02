// Publishes an empty second version of new packages.
//
// npm stops trusting publish.yml unless the workflow publishes a package within
// 2 days of `pok setup-publishing`. A second placeholder keeps the trust until
// the package has a release. The workflow runs this with Node alone, so it can't
// import a dependency.
//
// Usage: node publish-placeholders.mjs <name>[,<name>...] [--dry-run]

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REGISTRY = "https://registry.npmjs.org/";
// `pok setup-publishing` publishes the first version, and npm adds the second.
const SETUP_VERSIONS = ["0.0.0-setup", "0.0.0-stage"];
// Older than any version that a release can have.
const VERSION = "0.0.0-setup.1";

const [list = "", ...flags] = process.argv.slice(2);
const dryRun = flags.includes("--dry-run");
const names = list
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);
const wrong = names.filter((name) => !/^@notation\/[a-z0-9-]+$/.test(name));
if (!names.length || wrong.length) {
  console.error(`Expected names of @notation packages, not "${list}"`);
  process.exit(1);
}

async function publish(name) {
  const response = await fetch(REGISTRY + name.replace("/", "%2f"), {
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) {
    throw new Error("npm doesn't have it. Run `pok setup-publishing` first");
  }
  if (!response.ok) throw new Error(`npm answered ${response.status}`);
  const { versions } = await response.json();
  const others = Object.keys(versions).filter(
    (version) => !SETUP_VERSIONS.includes(version),
  );
  if (others.length) return `skipped, since it has ${others.at(-1)}`;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "placeholder-"));
  try {
    const manifest = {
      name,
      version: VERSION,
      description: "A placeholder. The first version follows.",
      repository: {
        type: "git",
        url: "git+https://github.com/notationlabs/notation.git",
      },
    };
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(manifest));
    // The tag keeps the placeholder from becoming the latest version.
    const args = ["publish", dir, "--access", "public", "--tag", "setup"];
    if (dryRun) args.push("--dry-run");
    execFileSync("npm", [...args, "--registry", REGISTRY], { stdio: "pipe" });
    return dryRun ? "would be published" : "published";
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
}

for (const name of names) {
  try {
    console.log(`${name}: ${await publish(name)}`);
  } catch (error) {
    console.error(`${name}: ${error.message}`);
    process.exitCode = 1;
  }
}
