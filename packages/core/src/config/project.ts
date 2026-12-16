import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { collectResourceGraph, isCredentialSource } from "@notation/resource";
import { configPath, filePaths } from "src/utils/paths";
import { parseConfig, type NotationConfig } from "./config";

/**
 * A loaded project. The project root is not stored here: every path resolves
 * against `projectRoot()`, so there is one source for it.
 */
export type Project = {
  config: NotationConfig;
};

// Imports can overlap while bundling, but share one active resource collector.
let imports = Promise.resolve();

/**
 * Loads the project's config: the file given to `setConfigFile`, or else the
 * `notation.config.ts` of the working directory's project. The config is bundled
 * to a temporary file under `node_modules/.cache/notation`, so its imports
 * resolve against the project's node_modules, and the file is deleted once
 * imported.
 */
export async function loadProject(): Promise<Project> {
  const file = configPath();
  try {
    await fs.access(file);
  } catch {
    throw new Error(`Config file not found: ${file}`);
  }
  const outfile = filePaths.configBundle();
  try {
    await esbuild.build({
      entryPoints: [file],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      packages: "external",
      logLevel: "silent",
      // The CLI enables source maps, so a frame in the config names
      // notation.config.ts and not the deleted bundle.
      sourcemap: "inline",
    });
    let value: unknown;
    const collecting = imports.then(() =>
      collectResourceGraph(
        async () => {
          value = (await import(pathToFileURL(outfile).href)).default;
        },
        { mode: "stateless" },
      ),
    );
    imports = collecting.then(
      () => {},
      () => {},
    );
    const graph = await collecting;
    const config = parseConfig(value, path.basename(file));

    for (const resource of graph.resources) {
      if (!isCredentialSource(resource)) {
        throw new Error(
          `Only stateless credential sources may be declared directly in config. Move ${resource.id} into the application or service.`,
        );
      }
    }

    if (
      typeof config.state === "object" &&
      config.state.token &&
      !graph.resources.includes(config.state.token.resource)
    ) {
      throw new Error("Declare the state token source in the config graph");
    }

    return { config };
  } finally {
    await fs.rm(outfile, { force: true });
  }
}
