import {
  createNdjsonEventEmitter,
  type ReconcilerEventEmitter,
} from "@notation/core";
import { redirectStdoutToStderr } from "./stdio";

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
