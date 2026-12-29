import { destroyApp, type Deployment } from "@notation/core";
import { getApproval, withApprovalProblems } from "./approval";
import { defaultLogger, type Logger } from "./logger";
import type { OutputMode } from "./output";
import { targetFlags, type CommandTarget } from "./plan";
import { showRun, startRun } from "./run";

export type DestroyCommandOptions = CommandTarget & {
  output?: OutputMode;
  /** How many resources destroy may delete at once. */
  concurrency?: number;
  logger?: Logger;
  /** Destroys without asking. */
  yes?: boolean;
  /** Approves the list that an earlier destroy printed with this code. */
  approve?: string;
};

export async function destroy(
  deployment: Deployment,
  opts: DestroyCommandOptions = {},
) {
  const output = opts.output ?? "text";
  const app = await startRun(deployment, "destroy", output, {
    logger: opts.logger ?? defaultLogger,
  });
  const again = `notation destroy ${targetFlags(deployment, opts)}`;
  const approval = await getApproval({
    app,
    workflow: "destroy",
    output,
    yes: opts.yes,
    approve: opts.approve,
    command: [
      again,
      ...(opts.concurrency === undefined
        ? []
        : [`--concurrency ${opts.concurrency}`]),
    ].join(" "),
  });

  await showRun(
    {
      app,
      workflow: "destroy",
      output,
      again,
    },
    ({ emit, executionId, signal }) =>
      withApprovalProblems(again, () =>
        destroyApp({
          deployment: app,
          emit,
          executionId,
          signal,
          concurrency: opts.concurrency,
          approval,
        }),
      ),
  );
}
