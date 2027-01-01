import { readFile } from "node:fs/promises";
import { readEntryExports } from "@notation/build";
import {
  buildFile,
  fromProjectRoot,
  getResourceGraph,
  graphSession,
  type GraphQuery,
  serveGraph,
  serveStateless,
  serveRequests,
  setConfigFile,
  type Deployment,
} from "@notation/core";
import { bundle, type BundleOptions } from "@notation/build/resources";
import { answerAtTerminal } from "./answer";
import { compile } from "./compile";
import { fromBlood, type Manifest } from "./blood";
import { redirectStdoutToStderr } from "./stdio";

/**
 * Ignores Ctrl-C in a process that applies changes for Blood. Blood can start
 * this process in the same process group as itself, so that a prompt can use the
 * terminal. Ctrl-C then reaches both processes. Blood decides when to stop, and
 * ends this process by closing its input.
 */
function leaveInterruptsToBlood(providers?: "plan" | "apply") {
  if (providers === "apply") process.on("SIGINT", () => {});
}

/** Runs `serveGraph` on stdin and stdout. Other output goes to stderr. */
export async function graph(
  deployment: Deployment,
  build = true,
  applyStateless = false,
  providers?: "plan" | "apply",
) {
  leaveInterruptsToBlood(providers);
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
      answerAtTerminal(),
    );
  } finally {
    restore();
  }
}

/** The first request supplies the declarations. Later requests use the
 * provider classes that evaluated them, including their named dependencies. */
export async function bloodGraph(providers?: "plan" | "apply") {
  leaveInterruptsToBlood(providers);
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
            answerAtTerminal(),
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
        const nativeSources = new Set(
          manifest.resources
            .filter((node) => !node.provider && !node.driver)
            .map((node) => node.id),
        );
        return { scope, resources, nativeSources };
      },
    );
  } finally {
    restore();
  }
}

type BuildInput = { id: string; write?: string; inspect?: boolean } & (
  | { type: "std/fs/File"; params: { filePath: string } }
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
    throw new Error(
      `Worker module list '${path}' has no index.mjs. Run notation compile to rebuild it.`,
    );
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
        const id = file.id;
        if (file.type === "std/fs/File") {
          return { exports: await workerExports(file.params.filePath) };
        }
        if (file.type !== "build/bundle/Bundle") {
          throw new Error(
            `Resource '${id}' is neither a module file nor a JavaScript bundle. Check that the TypeScript and Blood CLI versions match.`,
          );
        }
        const source = bundle(file.params);
        if (source.id !== file.id) {
          throw new Error(
            `The bundle ID '${source.id}' differs from the requested ID '${file.id}'. Recompile the app and retry.`,
          );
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
