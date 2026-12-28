import {
  destroyApp,
  resolveDeploymentId,
  type Deployment,
} from "@notation/core";
import { randomUUID } from "node:crypto";
import { CliError, ExitCode, withoutChanges } from "./cli-error";
import { compile } from "./compile";
import { confirm } from "./confirm";
import { isInteractive } from "./environment";
import { defaultLogger, type Logger } from "./logger";
import { runInterruptibly } from "./interrupt";
import { createEventRenderer, type OutputMode } from "./output";
import { targetFlags } from "./plan";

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
  const logger = opts.logger ?? defaultLogger;
  const output = opts.output ?? "text";
  const emit = createEventRenderer(output, logger);

  if (!deployment.declare) {
    await withoutChanges(() => compile(deployment, { logger }));
  }
  logger.info(`Destroying ${resolveDeploymentId(deployment)}\n`);
  if (!opts.yes) await approve(deployment, opts, output);

  const executionId = randomUUID();
  logger.info(`Execution ID ${executionId}`);

  await runInterruptibly((signal) =>
    destroyApp({
      deployment,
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
