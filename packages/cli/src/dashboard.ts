import { readFile } from "node:fs/promises";
import {
  NodeDurableRuntime,
  resolveDeploymentId,
  type DeploymentIdentity,
} from "@notation/core";
import { startDashboardServer } from "@notation/dashboard";

export async function dashboard(runtime: NodeDurableRuntime) {
  try {
    const server = await startDashboardServer({ state: runtime.state });
    server.server.once("close", () => runtime.close());
  } catch (error) {
    runtime.close();
    throw error;
  }
}

/** Blood has already evaluated the project and selected the stage. */
export async function bloodDashboard(
  options: DeploymentIdentity & {
    fake?: boolean;
    url?: string;
    tokenEnv?: string;
  },
) {
  const { app, stage, fake, url, tokenEnv } = options;
  resolveDeploymentId({ app, stage });
  if (fake) {
    const path = `.notation/fake/${app}--${stage}.json`;
    await startDashboardServer({
      state: {
        async values() {
          try {
            const file = JSON.parse(await readFile(path, "utf8"));
            if (!Array.isArray(file.resources)) {
              throw new Error(`Invalid state in ${path}`);
            }
            return file.resources;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
              return [];
            }
            throw error;
          }
        },
      },
    });
    return;
  }
  if (url !== undefined || tokenEnv !== undefined) {
    if (!url || !tokenEnv) {
      throw new Error("Shared state needs both a URL and a token variable");
    }
    await dashboard(
      await NodeDurableRuntime.openRemote({ app, stage }, url, tokenEnv),
    );
    return;
  }
  await dashboard(
    await NodeDurableRuntime.open({
      deployment: { app, stage, state: "sqlite" },
      databasePath:
        process.env.NOTATION_DATABASE_PATH ?? ".notation/workflows.db",
    }),
  );
}
