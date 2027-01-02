import {
  isStatelessChange,
  resolveDeploymentId,
  type Deployment,
  type PreparedApp,
  type ReconcilerEventEmitter,
  type ResourceAnswerer,
} from "@notation/core";
import { randomUUID } from "node:crypto";
import { createAnswerer } from "./answer";
import { markShown, markUnchanged } from "./cli-error";
import { isInteractive } from "./environment";
import { runInterruptibly } from "./interrupt";
import type { Logger } from "./logger";
import { createJsonOutput, type OutputMode } from "./output";
import { openScreen } from "./render/screen";
import { createRunView } from "./render/run-view";
import { headerLines, loadApp, withSteps } from "./start";
import { styler } from "./style";

/** Loads the app for a deploy or a destroy, and prints the first lines. */
export async function startRun(
  deployment: Deployment,
  command: "deploy" | "destroy",
  output: OutputMode,
  opts: { logger: Logger; compiled?: boolean },
): Promise<PreparedApp> {
  if (output !== "text") {
    const { restore } = createJsonOutput(output);
    return loadApp(deployment, command, opts).finally(restore);
  }
  const app = await withSteps((_screen, onStep) =>
    loadApp(deployment, command, { ...opts, onStep }),
  );
  for (const line of headerLines(styler(), command, app)) {
    opts.logger.info(line);
  }
  return app;
}

/** The operations that change a resource. */
const CHANGES = new Set(["create", "update", "delete", "rotate"]);

export type RunContext = {
  emit: ReconcilerEventEmitter;
  executionId: string;
  signal: AbortSignal;
  /** Not set when nobody can be asked, as in CI or with JSON output. */
  answer?: ResourceAnswerer;
};

/** Runs a deploy or a destroy, and shows its events and its result. */
export async function showRun(
  opts: {
    app: PreparedApp;
    workflow: "deploy" | "destroy";
    output: OutputMode;
    /** The command that runs the same thing again. */
    again: string;
    verbose?: boolean;
  },
  run: (context: RunContext) => Promise<unknown>,
): Promise<void> {
  const executionId = randomUUID();
  let finished = false;
  // Whether a row says what happened to a resource. If none does, a failed
  // run only has its error, and that is printed like any other error.
  let acted = false;
  // Whether the events say that the run changed nothing. A run that sent none
  // may have changed something.
  let started = false;
  let changing = false;
  const stateless = opts.app.deployment.state === false;
  const runWith = async (
    emit: ReconcilerEventEmitter,
    signal: AbortSignal,
    answer?: ResourceAnswerer,
  ) => {
    try {
      await run({
        emit: (event) => {
          if (event.event === "reconciler.run.started") started = true;
          if (event.event === "reconciler.run.finished") finished = true;
          if (event.event === "reconciler.operation.lifecycle") {
            changing ||=
              event.status === "start" && CHANGES.has(event.operation);
          }
          if (stateless && isStatelessChange(event)) changing = true;
          if (event.event === "reconciler.resource.finished") {
            acted ||= !["unchanged", "kept", "not-run"].includes(event.outcome);
          }
          return emit(event);
        },
        executionId,
        signal,
        answer,
      });
    } catch (error) {
      if (finished && acted) markShown(error);
      if (started && !changing) markUnchanged(error);
      throw error;
    }
  };

  if (opts.output !== "text") {
    const { emit, restore } = createJsonOutput(opts.output);
    await runInterruptibly((signal) => runWith(emit, signal)).finally(restore);
    return;
  }

  const view = createRunView({
    screen: openScreen(),
    style: styler(),
    workflow: opts.workflow,
    deploymentId: resolveDeploymentId(opts.app.deployment),
    again: opts.again,
    verbose: opts.verbose,
  });
  if (opts.verbose) view.print(`Execution ID ${executionId}`);
  await runInterruptibly(
    async (signal) => {
      try {
        await runWith(
          view.emit,
          signal,
          isInteractive()
            ? createAnswerer({ pause: view.pause, signal })
            : undefined,
        );
      } catch (error) {
        if (signal.aborted) view.stop();
        else if (finished && acted) view.finish();
        else view.close();
        throw error;
      }
      // The view can't tell what happened without the event that ends a run.
      if (finished) view.finish();
      else view.close();
    },
    { beforeExit: view.close },
  );
}
