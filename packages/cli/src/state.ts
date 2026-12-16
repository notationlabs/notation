import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { parseEnv } from "node:util";
import {
  configPath,
  fromProjectRoot,
  NodeDurableRuntime,
  projectRoot,
  type DeploymentIdentity,
  type ManagedStateStore,
} from "@notation/core";
import type { CredentialRef } from "@notation/resource";
import { sources } from "@notation/std/stateless";
import { offerStateToken } from "./state-token";
import { saveStateUrl } from "./state-url";

const key = "NOTATION_STATE_TOKEN";

export function defaultStateToken(): CredentialRef<string> {
  const source =
    process.env[key] !== undefined
      ? new sources.Env("state-token", { config: { key } })
      : new sources.Dotenv("state-token", { config: { path: ".env", key } });

  return source.credentials.value;
}

export async function hasLocalToken() {
  if (process.env[key] !== undefined) return true;

  try {
    return (
      parseEnv(await readFile(fromProjectRoot(".env"), "utf8"))[key] !==
      undefined
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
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
    async (existing) => {
      if (!(await hasLocalToken())) {
        if (existing || !interactive) {
          throw new Error(
            `Set ${key} to connect to the state store and rerun the command.`,
          );
        }

        await offerStateToken(projectRoot());
      }

      return defaultStateToken();
    },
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
