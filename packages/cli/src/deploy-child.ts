import {
  configPath,
  type Deployment,
  resolveDeploymentId,
  shellQuote,
} from "@notation/core";
import { spawn as nodeSpawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Logger } from "./logger";
import type { ApprovalRequiredEvent } from "./approval";
import type { RunEvent } from "./render/run-events";
import { createRunView } from "./render/run-view";
import { openScreen } from "./render/screen";
import { styler } from "./style";

export type DeployChildOptions = {
  deployment: Pick<Deployment, "app" | "stage" | "state">;
  logger: Logger;
  /** Goes above the rows of this deploy. */
  heading: string;
  /** Set when the Blood CLI asked the TypeScript front end to watch. */
  bloodCli?: string;
  spawn?: typeof nodeSpawn;
  proc?: Pick<NodeJS.Process, "on" | "off" | "kill" | "pid">;
};

const forwardedSignals = ["SIGINT", "SIGTERM"] as const;

/**
 * Runs one deploy in a child CLI process. The infra bundle, its resource
 * graph and the module cache live and die with the child, so a long-lived
 * parent (watch) never accumulates them. Events arrive as NDJSON on the
 * child's stdout, and this process shows them. Its errors arrive on stderr.
 * A child never deletes data, because nobody can answer its question.
 *
 * The child loads the same config file again and resolves the deployment
 * from the stage. `watch` stops when the config changes, so the child reads
 * the same config as the parent.
 *
 * Resolves with the child's exit code. The child prints its own errors, so a
 * failed deploy does not reject.
 */
export function deployInChild({
  deployment,
  logger,
  heading,
  bloodCli,
  spawn = nodeSpawn,
  proc = process,
}: DeployChildOptions): Promise<number | null> {
  const again = `notation deploy --stage ${shellQuote(deployment.stage)}`;
  const view = createRunView({
    screen: openScreen(),
    style: styler(),
    workflow: "deploy",
    deploymentId: resolveDeploymentId(deployment),
    again,
    heading,
  });
  let finished = false;
  let refused: ApprovalRequiredEvent | undefined;
  // The error that ends the child, which goes below the heading.
  let problem = "";
  const command = bloodCli ?? process.execPath;
  const args = [
    ...(bloodCli
      ? ["deploy", "--live"]
      : [...process.execArgv, process.argv[1]!, "deploy"]),
    "--config",
    configPath(),
    "--stage",
    deployment.stage,
    "--json",
    "--no-compile",
    ...(deployment.state === false ? [] : ["--no-drift-detection"]),
  ];

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });

    // A parent signalled on its own (e.g. by a task runner) would otherwise
    // exit and leave the deploy running unobserved. Every signal is passed
    // on, including a second Ctrl-C, and the child decides what to do with
    // it. Once the child has exited, the first signal is raised again
    // without a handler, so the parent exits as it would without one. The
    // parent waits for the child because the child writes its events to the
    // parent's stdout pipe: if the parent exited first, a write could fail
    // before the child had released the deployment hold.
    let received: NodeJS.Signals | undefined;
    const onSignal = (signal: NodeJS.Signals) => {
      received ??= signal;
      child.kill(signal);
    };
    const stopForwarding = () => {
      for (const signal of forwardedSignals) proc.off(signal, onSignal);
    };
    for (const signal of forwardedSignals) proc.on(signal, onSignal);

    const events = createInterface({ input: child.stdout! });
    events.on("line", (line) => {
      if (!line.trim()) return;
      try {
        const event = JSON.parse(line) as RunEvent | ApprovalRequiredEvent;
        if (event.event === "approval.required") {
          refused = event;
          return;
        }
        if (event.event === "reconciler.run.finished") finished = true;
        view.emit(event);
      } catch {
        logger.info(line);
      }
    });

    // Goes through this process, so that it's printed above the live rows.
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => {
      if (problem || chunk.includes("✗")) problem += chunk;
      else process.stderr.write(chunk);
    });

    child.once("error", (err) => {
      view.close();
      stopForwarding();
      if (received) proc.kill(proc.pid, received);
      reject(err);
    });
    child.once("close", (code) => {
      if (refused) view.print(...refusal(refused, again));
      else if (problem) view.head();
      if (received) view.stop();
      else if (finished) view.finish();
      else view.close();
      if (problem && !refused) process.stderr.write(problem);
      stopForwarding();
      if (received) proc.kill(proc.pid, received);
      resolve(code);
    });
  });
}

/** What `watch` prints when a change would delete data. */
function refusal({ deletes }: ApprovalRequiredEvent, again: string): string[] {
  const style = styler();
  return [
    `${style("red", "✗")} ${style("bold", "Not deployed, because it would delete data")}`,
    ...deletes.map(
      ({ id, data }) =>
        `  ${style("red", "-")} ${style("red", id)}  ${style(["red", "bold"], `and its ${data}`)}`,
    ),
    "",
    "To review and approve it, run this in another terminal:",
    `  ${style("cyan", again)}`,
  ];
}
