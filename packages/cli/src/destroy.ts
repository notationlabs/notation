import {
  destroyApp,
  resolveDeploymentId,
  type Deployment,
} from "@notation/core";
import { CliError, ExitCode } from "./cli-error";
import { confirm } from "./confirm";
import { isInteractive } from "./environment";
import { defaultLogger, type Logger } from "./logger";
import type { OutputMode } from "./output";
import { targetFlags } from "./plan";
import { showRun, startRun } from "./run";

export type DestroyCommandOptions = {
  output?: OutputMode;
  /** How many resources destroy may delete at once. */
  concurrency?: number;
  logger?: Logger;
  /** Destroys without asking. */
  yes?: boolean;
  config?: string;
};

export async function destroy(
  deployment: Deployment,
  opts: DestroyCommandOptions = {},
) {
  const output = opts.output ?? "text";
  const app = await startRun(deployment, "destroy", output, {
    logger: opts.logger ?? defaultLogger,
  });
  if (!opts.yes) await approve(deployment, opts, output);

  await showRun(
    {
      app,
      workflow: "destroy",
      output,
      again: `notation destroy ${targetFlags(deployment, opts)}`,
    },
    ({ emit, executionId, signal }) =>
      destroyApp({
        deployment: app,
        emit,
        executionId,
        signal,
        concurrency: opts.concurrency,
      }),
  );
}

async function approve(
  deployment: Deployment,
  opts: DestroyCommandOptions,
  output: OutputMode,
): Promise<void> {
  const id = resolveDeploymentId(deployment);
  const canAsk = output === "text" && isInteractive();
  if (canAsk && (await confirm(`Destroy ${id} and delete its data?`))) return;
  throw new CliError(canAsk ? "Stopped" : "This destroy needs approval", {
    exitCode: ExitCode.NeedsApproval,
    details: ["Nothing was changed"],
    ...(canAsk
      ? {}
      : {
          fix: {
            text: `To destroy ${id} and delete its data, run:`,
            command: `notation destroy ${targetFlags(deployment, opts)} --yes`,
          },
        }),
  });
}
