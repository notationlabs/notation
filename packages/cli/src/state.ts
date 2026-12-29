import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import {
  configPath,
  loadProject,
  loadStateToken,
  NodeDurableRuntime,
  setConfigFile,
  stateOrigin,
  type DeploymentIdentity,
  type ManagedStateStore,
  type RemoteStateStore,
} from "@notation/core";
import { bloodState } from "./blood-state";
import { bloodStateFile, saveStateUrl } from "./state-url";
import { redirectStdoutToStderr } from "./stdio";

type Connection = DeploymentIdentity & {
  url?: string;
  store?: string;
  config?: string;
  bloodState?: string;
  deploy?: boolean;
};

/** Recheck the destination against the graph before sending any credentials. */
async function projectState(options: Connection): Promise<RemoteStateStore> {
  setConfigFile(options.config);
  const { config } = await loadProject();
  const { state } = config;
  if (
    config.app === options.app &&
    typeof state === "object" &&
    (state.url
      ? options.url && stateOrigin(state.url) === stateOrigin(options.url)
      : "declare" in state && state.name === options.store)
  ) {
    return state;
  }
  throw new Error("The app or its state store changed after loading the graph");
}

/**
 * Prints the address and the token of the state store for the Blood CLI, which
 * reads them from a pipe. With `deploy`, it first makes a managed store that
 * isn't there yet.
 */
export async function accessState(options: Connection) {
  const { write, restore } = redirectStdoutToStderr();
  const { app, stage } = options;
  try {
    const state = options.bloodState
      ? await bloodState(JSON.parse(options.bloodState))
      : await projectState(options);
    if (options.deploy && !state.url && "declare" in state) {
      const { url, token, runtime } = await deployStateStore(
        { app, stage },
        state,
        "deploy",
        false,
      );
      runtime.close();
      write(JSON.stringify({ url, token }));
      return;
    }
    const token = await loadStateToken({ app, stage }, state);
    write(JSON.stringify({ url: stateOrigin(state.url), token }));
  } finally {
    restore();
  }
}

export async function deployStateStore(
  deployment: DeploymentIdentity,
  store: ManagedStateStore,
  command: "deploy" | "state deploy",
  pretty: boolean,
) {
  const interactive = Boolean(
    pretty && process.stdin.isTTY && process.stderr.isTTY && !process.env.CI,
  );
  const config = configPath();
  const file =
    !store.url && config.endsWith(".blood")
      ? bloodStateFile(config, await readFile(config, "utf8"))
      : config;
  const original =
    store.url || !file
      ? ""
      : await readFile(file, "utf8").catch((error) => {
          // A Blood package can put the declaration in any source file.
          if (file.endsWith(".blood") && error.code === "ENOENT") return "";
          throw error;
        });

  if (interactive && !store.url) {
    const prompt = createInterface({
      input: process.stdin,
      output: process.stderr,
    });

    try {
      const answer = await prompt.question(
        command === "deploy"
          ? `Connect to state store ${store.name} or create it if missing? [y/N] `
          : `Deploy state store ${store.name} and enable its endpoint? [y/N] `,
      );

      if (!/^y(es)?$/i.test(answer.trim())) {
        throw new Error("Deployment cancelled");
      }
    } finally {
      prompt.close();
    }
  }

  const deployed = await NodeDurableRuntime.deployStore(
    deployment,
    store,
    command,
  );
  const { url, runtime } = deployed;

  if (!store.url) {
    try {
      if (file) {
        await saveStateUrl(
          file,
          original,
          { name: store.name, url },
          interactive,
        );
      } else {
        console.error(
          `Add url: ${JSON.stringify(url)} to the SharedState declaration in your Blood package.`,
        );
      }
    } catch (error) {
      runtime.close();
      throw error;
    }
  }

  return deployed;
}
