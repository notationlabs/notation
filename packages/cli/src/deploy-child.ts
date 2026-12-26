import {
  configPath,
  type Deployment,
  type ReconcilerEventEmitter,
} from "@notation/core";
import { spawn as nodeSpawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Logger } from "./logger";
import { createPrettyRenderer } from "./output";

export type DeployChildOptions = {
  deployment: Pick<Deployment, "app" | "stage" | "state">;
  logger: Logger;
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
 * child's stdout; its logs pass through on stderr.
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
  bloodCli,
  spawn = nodeSpawn,
  proc = process,
}: DeployChildOptions): Promise<number | null> {
  const emit = createPrettyRenderer(logger);
  const command = bloodCli ?? process.execPath;
  const args = [
    ...(bloodCli
      ? ["deploy", "--live"]
      : [
          ...process.execArgv,
          process.argv[1]!,
          "deploy",
          "--config",
          configPath(),
        ]),
    "--stage",
    deployment.stage,
    ...(bloodCli ? [] : ["--json"]),
    "--no-compile",
    ...(deployment.state === false ? [] : ["--no-drift-detection"]),
  ];

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "inherit"],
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
        const { version: _, ...event } = JSON.parse(line);
        void emit(event as Parameters<ReconcilerEventEmitter>[0]);
      } catch {
        logger.info(line);
      }
    });

    child.once("error", (err) => {
      stopForwarding();
      if (received) proc.kill(proc.pid, received);
      reject(err);
    });
    child.once("close", (code) => {
      stopForwarding();
      if (received) proc.kill(proc.pid, received);
      resolve(code);
    });
  });
}
