import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import {
  configPath,
  loadProject,
  NodeDurableRuntime,
  serveState,
  setConfigFile,
  stateOrigin,
  type DeploymentIdentity,
  type ManagedStateStore,
} from "@notation/core";
import { saveStateUrl } from "./state-url";
import { redirectStdoutToStderr } from "./stdio";

/** A Blood app names a token variable. A TypeScript app supplies a credential
 * reference in its config. Only connect to the origin that the graph named. */
export async function connectState(
  options: DeploymentIdentity & {
    url: string;
    tokenEnv?: string;
    config?: string;
  },
) {
  const { write, restore } = redirectStdoutToStderr();
  const { app, stage, url, tokenEnv } = options;
  try {
    let runtime: NodeDurableRuntime;
    if (tokenEnv !== undefined) {
      runtime = await NodeDurableRuntime.openRemote(
        { app, stage },
        url,
        tokenEnv,
      );
    } else {
      setConfigFile(options.config);
      const { config } = await loadProject();
      const { state } = config;
      if (
        config.app !== app ||
        typeof state !== "object" ||
        stateOrigin(state.url) !== stateOrigin(url)
      ) {
        throw new Error(
          "The app or its state store changed after loading the graph",
        );
      }
      runtime = await NodeDurableRuntime.open({
        deployment: { app, stage, state },
      });
    }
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
  pretty: boolean,
) {
  const interactive = Boolean(
    pretty && process.stdin.isTTY && process.stderr.isTTY && !process.env.CI,
  );
  const file = configPath();
  const original = await readFile(file, "utf8");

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

  const { url, runtime } = await NodeDurableRuntime.deployStore(
    deployment,
    store,
    command,
  );

  if (!store.url) {
    try {
      await saveStateUrl(
        file,
        original,
        { name: store.name, url },
        interactive,
      );
    } catch (error) {
      runtime.close();
      throw error;
    }
  }

  return { url, runtime };
}
