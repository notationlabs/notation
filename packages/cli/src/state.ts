import { readFile } from "node:fs/promises";
import {
  checkStoreCredentials,
  configPath,
  loadProject,
  NodeDurableRuntime,
  serveState,
  setConfigFile,
  stateOrigin,
  type DeploymentIdentity,
  type ManagedStateStore,
  type RemoteStateStore,
} from "@notation/core";
import { bloodState } from "./blood-state";
import { CliError, ExitCode } from "./cli-error";
import { confirm } from "./confirm";
import { isInteractive } from "./environment";
import { rethrowCredentialProblem } from "./start";
import { bloodStateFile, saveStateUrl } from "./state-url";
import { redirectStdoutToStderr } from "./stdio";

type Connection = DeploymentIdentity & {
  url?: string;
  store?: string;
  config?: string;
  bloodState?: string;
  deploy?: boolean;
  find?: boolean;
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

export async function connectState(options: Connection) {
  const { write, restore } = redirectStdoutToStderr();
  const { app, stage } = options;
  try {
    const state = options.bloodState
      ? await bloodState(JSON.parse(options.bloodState))
      : await projectState(options);
    if (options.find && !state.url && "declare" in state) {
      const runtime = await NodeDurableRuntime.findStore({ app, stage }, state);
      if (!runtime) {
        write(
          JSON.stringify({
            deploymentId: `${app}:${stage}`,
            missingStore: state.name,
          }) + "\n",
        );
        return;
      }
      try {
        await serveState(runtime, { input: process.stdin, write });
      } finally {
        runtime.close();
      }
      return;
    }
    const runtime =
      options.deploy && !state.url && "declare" in state
        ? (await deployStateStore({ app, stage }, state, "deploy", false))
            .runtime
        : await NodeDurableRuntime.open({ deployment: { app, stage, state } });
    try {
      await serveState(runtime, { input: process.stdin, write });
    } finally {
      runtime.close();
    }
  } finally {
    restore();
  }
}

export async function deployStateStore(
  deployment: DeploymentIdentity,
  store: ManagedStateStore,
  command: "deploy" | "state deploy",
  text: boolean,
) {
  const interactive = text && isInteractive();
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

  // Deploy has already checked every provider that the app uses.
  if (command === "state deploy") {
    await checkStoreCredentials(deployment, store).catch(
      rethrowCredentialProblem,
    );
  }

  if (interactive && !store.url) {
    const approved = await confirm(
      command === "deploy"
        ? `Connect to the state store ${store.name}, or create it if it's missing?`
        : `Deploy the state store ${store.name} and enable its endpoint?`,
    );
    if (!approved) {
      throw new CliError("Stopped", {
        exitCode: ExitCode.NeedsApproval,
        details: ["Nothing was changed"],
      });
    }
  }

  const { url, runtime } = await NodeDurableRuntime.deployStore(
    deployment,
    store,
    command,
  );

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

  return { url, runtime };
}
