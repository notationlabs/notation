import {
  createLoggerReconcilerSubscriber,
  createNdjsonEventEmitter,
  type ReconcilerEventEmitter,
} from "@notation/core";
import type { Logger } from "./logger";
import { redirectStdoutToStderr } from "./stdio";
import { styler } from "./style";

/** `json-indented` prints the same events as `json`, on more than one line. */
export type OutputMode = "text" | "json" | "json-indented";

/** Without `--json`, `--pretty` is still accepted and has no effect. */
export function resolveOutputMode(flags: {
  json?: boolean;
  pretty?: boolean;
}): OutputMode {
  if (!flags.json) return "text";
  return flags.pretty ? "json-indented" : "json";
}

export type JsonOutput = {
  /** Prints one of the reconciler's events. */
  emit: ReconcilerEventEmitter;
  /** Prints an event of the CLI itself, such as `plan.finished`. */
  print: (event: { event: string } & Record<string, unknown>) => void;
  restore: () => void;
};

/** Prints events on stdout, and moves all other output to stderr. */
export function createJsonOutput(
  mode: Exclude<OutputMode, "text">,
): JsonOutput {
  const { write, restore } = redirectStdoutToStderr();
  const print = (line: string) =>
    write(
      mode === "json" ? line : `${JSON.stringify(JSON.parse(line), null, 2)}\n`,
    );
  return {
    emit: createNdjsonEventEmitter(print),
    print: (event) => print(`${JSON.stringify({ version: 1, ...event })}\n`),
    restore,
  };
}

export function createEventRenderer(
  mode: OutputMode,
  logger: Logger,
): ReconcilerEventEmitter {
  return mode === "text"
    ? createTextRenderer(logger)
    : createJsonOutput(mode).emit;
}

/**
 * Logs each event as a line of text at the event's level. The colours of a
 * line follow the stream it is written to: stdout for info lines, and stderr
 * for warnings and errors.
 */
export function createTextRenderer(logger: Logger): ReconcilerEventEmitter {
  const stdout = styler(process.stdout);
  const stderr = styler(process.stderr);
  return createLoggerReconcilerSubscriber({
    logger,
    style: (format, text, level) =>
      (level === "info" ? stdout : stderr)(format, text),
  });
}
