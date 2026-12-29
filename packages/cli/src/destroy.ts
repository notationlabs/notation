import {
  destroyApp,
  resolveDeploymentId,
  type Deployment,
} from "@notation/core";
import { randomUUID } from "node:crypto";
import { compile } from "./compile";
import { defaultLogger, type Logger } from "./logger";
import { withConfirmedTarget } from "./confirm-target";
import { runInterruptibly } from "./interrupt";
import { createEventRenderer, type OutputMode } from "./output";

export type DestroyCommandOptions = {
  output?: OutputMode;
  /** How many resources destroy may delete at once. */
  concurrency?: number;
  /** From `--confirm-target`. */
  confirmTarget?: string;
  logger?: Logger;
};

export async function destroy(
  deployment: Deployment,
  opts: DestroyCommandOptions = {},
) {
  const logger = opts.logger ?? defaultLogger;
  const emit = createEventRenderer(opts.output ?? "pretty", logger);

  if (!deployment.declare) {
    await compile(deployment, { logger });
  }
  logger.info(`Destroying ${resolveDeploymentId(deployment)}\n`);
  await withConfirmedTarget(opts.confirmTarget, (confirmTarget) => {
    const executionId = randomUUID();
    logger.info(`Execution ID ${executionId}`);
    return runInterruptibly((signal) =>
      destroyApp({
        deployment,
        emit,
        executionId,
        signal,
        concurrency: opts.concurrency,
        confirmTarget,
      }),
    );
  });
}
