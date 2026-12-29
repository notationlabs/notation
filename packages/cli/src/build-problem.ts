import path from "node:path";
import { projectRoot } from "@notation/core";
import { CliError } from "./cli-error";

/**
 * Turns an error from the bundler into one for the user. The bundler puts the
 * stack of a plugin's error in its message, and the stack shows only files
 * of Notation.
 */
export function buildProblem(error: unknown): CliError {
  const message = error instanceof Error ? error.message : String(error);
  const root = projectRoot() + path.sep;
  const lines = message
    .split("\n")
    .filter(
      (line) =>
        line.trim() !== "" &&
        !/^Build failed with \d+ errors?:/.test(line) &&
        !/^\s+at .+/.test(line) &&
        !/^\[plugin [^\]]+\]/.test(line),
    )
    .map((line) => line.replaceAll(root, "").replace(/^\w*Error: /, ""));
  return new CliError("The build failed", { details: lines, cause: error });
}
