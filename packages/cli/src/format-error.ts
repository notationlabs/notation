import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";

/**
 * Formats an error as its name and message, and then the place in the project
 * at `root` that it came from. The errors in an AggregateError follow, and
 * each cause follows on a line that starts with `Caused by:`. Every line
 * after the first is indented by two spaces.
 */
export function formatError(error: unknown, root: string): string {
  return errorLines(error, root, new Set())
    .join("\n")
    .replaceAll(/\n(?=.)/g, "\n  ");
}

function errorLines(
  error: unknown,
  root: string,
  seen: Set<unknown>,
): string[] {
  if (!(error instanceof Error)) return [inspect(error)];
  if (seen.has(error)) return [];
  seen.add(error);
  const lines = [
    error.message ? `${error.name}: ${error.message}` : error.name,
  ];
  const source = sourceOf(error, root);
  if (source) lines.push(`Source: ${source}`);
  if (error instanceof AggregateError && Array.isArray(error.errors)) {
    for (const inner of error.errors) {
      lines.push(...errorLines(inner, root, seen).map((line) => `  ${line}`));
    }
  }
  if (error.cause !== undefined) {
    const cause = errorLines(error.cause, root, seen);
    if (cause.length > 0) {
      cause[0] = `Caused by: ${cause[0]}`;
      lines.push(...cause);
    }
  }
  return lines;
}

/** The first frame of a file in the project, such as `infra/main.ts:17:43`. */
function sourceOf(error: Error, root: string): string | undefined {
  if (typeof error.stack !== "string") return undefined;
  for (const line of error.stack.split("\n")) {
    const file = framePath(line);
    if (file === undefined || !isProjectFile(file, root)) continue;
    return `${path.relative(root, file)}${line.match(/:\d+:\d+/)![0]}`;
  }
  return undefined;
}

/**
 * Returns the lines of `stack` that `formatError` keeps: the frames of files
 * in the project at `root`, and the "Caused by:" line of each cause.
 */
export function projectFrames(stack: string, root: string): string[] {
  return stack.split("\n").filter((line) => {
    if (line.startsWith("Caused by:")) return true;
    const file = framePath(line);
    return file !== undefined && isProjectFile(file, root);
  });
}

// Reads the file from a V8 frame, in either of its two forms:
//   at fn (/path/to/file.ts:1:2)
//   at /path/to/file.ts:1:2
// The path may contain spaces. Frames without a file location, such as
// `at Promise.all (index 0)` and `node:internal` frames, give undefined.
function framePath(line: string): string | undefined {
  const match = line.match(/^\s+at (?:.*? \()?(.+?):\d+:\d+\)?$/);
  const file = match?.[1];
  if (!file) return undefined;
  if (file.startsWith("file:")) {
    try {
      return fileURLToPath(file);
    } catch {
      return undefined;
    }
  }
  return path.isAbsolute(file) ? file : undefined;
}

function isProjectFile(file: string, root: string): boolean {
  const relative = path.relative(root, file);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return false;
  }
  return !relative.split(path.sep).includes("node_modules");
}
