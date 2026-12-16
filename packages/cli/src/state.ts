import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import {
  configPath,
  NodeDurableRuntime,
  type DeploymentIdentity,
  type ManagedStateStore,
} from "@notation/core";
import { saveStateUrl } from "./state-url";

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
