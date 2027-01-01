import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Leaves out blood/packages/blueprints, because its generated manifest has no
// version.
const MANIFEST =
  /^blood\/packages\/(?:(?!blueprints\/)[^/]+\/package|cli\/version)\.blood$/;
const MANIFEST_VERSION = /^( {4}version: "|const VERSION: str = ")[^"]*(?=")/m;
const RELEASE_TAG =
  /(url: "https:\/\/github\.com\/notationlabs\/notation\.git", tag: "v|sh install\.sh v)\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?/g;

/**
 * Sets the version of the Blood packages, also in the `notation` command, and the release tag
 * that the Blood docs and the installer tell users to install. Returns the paths of the files
 * that contain either, relative to `root`.
 */
export function setBloodVersion(root: string, version: string): string[] {
  const tracked = execFileSync(
    "git",
    ["ls-files", "-z", "blood/packages", "blood/docs", "blood/install.sh"],
    { cwd: root, encoding: "utf8" },
  )
    .split("\0")
    .filter(
      (file) =>
        MANIFEST.test(file) || /^blood\/(docs\/.*\.md|install\.sh)$/.test(file),
    );

  const files: string[] = [];
  let tags = 0;
  for (const file of tracked) {
    const path = join(root, file);
    const source = readFileSync(path, "utf8");
    const isManifest = MANIFEST.test(file);
    const pattern = isManifest ? MANIFEST_VERSION : RELEASE_TAG;
    if (source.search(pattern) < 0) {
      if (isManifest) throw new Error(`${file} has no version`);
      continue;
    }
    if (!isManifest) tags++;
    writeFileSync(
      path,
      source.replace(pattern, (_, prefix: string) => prefix + version),
    );
    files.push(file);
  }
  if (tags === 0)
    throw new Error(
      "No page in blood/docs installs Notation from a release tag",
    );
  return files;
}
