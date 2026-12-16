import { cpSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import type { Project } from "../e2e";

export function installPreviousRuntime(project: Project) {
  const pkg = join(import.meta.dirname, "../..");
  const previous = "node_modules/@notation/cloudflare-previous";
  cpSync(join(pkg, "dist"), join(project.root, previous, "dist"), {
    recursive: true,
  });
  symlinkSync(
    join(pkg, "node_modules"),
    join(project.root, previous, "node_modules"),
    "dir",
  );
  project.write(
    `${previous}/package.json`,
    project.read("node_modules/@notation/cloudflare/package.json"),
  );
  const bundle = `${previous}/dist/services/runtime.mjs`;
  project.write(
    bundle,
    project.read(bundle).replace('"no-store"', '"private, no-store"'),
  );
}
