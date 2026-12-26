import { readFile } from "node:fs/promises";
import { readEntryExports } from "@notation/build";
import {
  buildFile,
  fromProjectRoot,
  serveGraph,
  serveSources,
  serveRequests,
  setConfigFile,
  type Deployment,
} from "@notation/core";
import { bundle, type BundleOptions } from "@notation/build/resources";
import { fs } from "@notation/std/resources";
import { compile } from "./compile";
import { redirectStdoutToStderr } from "./stdio";

/** Runs `serveGraph` on stdin and stdout. Other output goes to stderr. */
export async function graph(deployment: Deployment, build = true) {
  const { write, restore } = redirectStdoutToStderr();
  try {
    if (build) {
      await compile(deployment);
    }
    await serveGraph(deployment, { input: process.stdin, write });
  } finally {
    restore();
  }
}

export async function sources() {
  setConfigFile("notation.config.ts");
  const { write, restore } = redirectStdoutToStderr();
  try {
    await serveSources({ input: process.stdin, write });
  } finally {
    restore();
  }
}

type BuildInput = { id: string; write?: string; inspect?: boolean } & (
  | { type: "std/fs/File"; params: { filePath: string } }
  | { type: "std/fs/Zip"; params: { sourceFilePath: string } }
  | { type: "build/bundle/Bundle"; params: BundleOptions }
);

async function workerExports(path: string) {
  const source = await readFile(fromProjectRoot(path), "utf8");
  if (!path.endsWith(".modules.json")) {
    return readEntryExports(path, source, "workerd");
  }
  const modules: { name: string; content_base64: string }[] = JSON.parse(source);
  const main = modules.find((part) => part.name === "index.mjs");
  if (!main) {
    throw new Error(`No index.mjs in ${path}`);
  }
  return readEntryExports(
    main.name,
    Buffer.from(main.content_base64, "base64").toString(),
    "workerd",
  );
}

/** Build the same bytes as a TypeScript app at the root of a Blood package. */
export async function buildFiles() {
  setConfigFile("notation.config.ts");
  const { write, restore } = redirectStdoutToStderr();
  try {
    await serveRequests<BuildInput>(
      { input: process.stdin, write },
      async (file) => {
        if (file.type === "std/fs/File") {
          return { exports: await workerExports(file.params.filePath) };
        }
        if (file.type === "std/fs/Zip") {
          const archive = new fs.Zip(file.id, {
            config: { sourceFilePath: file.params.sourceFilePath },
          });
          const params = await archive.getParams();
          return await buildFile(file.id, params, file.write, () =>
            archive.create(params, {} as never),
          );
        }
        if (file.type !== "build/bundle/Bundle") {
          throw new Error("Expected a zip or a bundle");
        }
        const source = bundle(file.params);
        if (source.id !== file.id) {
          throw new Error(`Expected bundle ${source.id}, got ${file.id}`);
        }
        if (file.inspect) {
          return { exports: source.exports };
        }
        const params = await source.getParams();
        return {
          ...(await buildFile(file.id, params, file.write, () =>
            source.create(params),
          )),
          exports: source.exports,
        };
      },
    );
  } finally {
    restore();
  }
}
