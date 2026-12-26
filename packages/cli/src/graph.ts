import { readFile } from "node:fs/promises";
import { readEntryExports } from "@notation/build";
import {
  buildFile,
  fromProjectRoot,
  getResourceGraph,
  graphSession,
  type GraphQuery,
  serveGraph,
  serveSources,
  serveStateless,
  serveRequests,
  setConfigFile,
  type Deployment,
} from "@notation/core";
import { bundle, type BundleOptions } from "@notation/build/resources";
import { fs } from "@notation/std/resources";
import { compile } from "./compile";
import { fromBlood, type Manifest } from "./blood";
import { redirectStdoutToStderr } from "./stdio";

/** Runs `serveGraph` on stdin and stdout. Other output goes to stderr. */
export async function graph(
  deployment: Deployment,
  build = true,
  applyStateless = false,
  providers?: "plan" | "apply",
) {
  const { write, restore } = redirectStdoutToStderr();
  try {
    if (build) {
      await compile(deployment);
    }
    await serveGraph(
      deployment,
      { input: process.stdin, write },
      applyStateless,
      providers,
    );
  } finally {
    restore();
  }
}

/** The first request supplies the declarations. Later requests use the
 * provider classes that evaluated them, including their named dependencies. */
export async function bloodGraph(providers?: "plan" | "apply") {
  const { write, restore } = redirectStdoutToStderr();
  try {
    let session: Awaited<ReturnType<typeof graphSession>> | undefined;
    await serveRequests<{ manifest: Manifest } | GraphQuery>(
      { input: process.stdin, write },
      async (request) => {
        if ("manifest" in request) {
          if (session) throw new Error("The graph was already declared");
          if (request.manifest.stateless) {
            throw new Error("Expected a stateful app");
          }
          session = await graphSession(
            await fromBlood(request.manifest),
            providers,
            write,
          );
          return session.manifest;
        }
        if (!session) throw new Error("Send the Blood manifest first");
        return session.answer(request);
      },
    );
  } finally {
    restore();
  }
}

export async function bloodStateless() {
  const { write, restore } = redirectStdoutToStderr();
  try {
    await serveStateless<Manifest>(
      { input: process.stdin, write },
      async (manifest) => {
        if (!manifest.stateless) throw new Error("Expected a stateless app");
        const { app, stage, declare } = await fromBlood(manifest);
        const scope = { app, stage };
        const { resources } = await getResourceGraph(declare!, scope, {
          mode: "stateless",
        });
        return { scope, resources };
      },
    );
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
  const modules: { name: string; content_base64: string }[] =
    JSON.parse(source);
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
