import { AwsTargetError } from "@notation/core";

/** The exit codes of the CLI, other than those of a signal. */
export const ExitCode = {
  /** It worked. */
  Ok: 0,
  /** It failed, and may have changed something. */
  Failed: 1,
  /** It stopped before it created or changed anything. */
  Unchanged: 2,
  /** It needs approval, and nothing was changed. */
  NeedsApproval: 3,
} as const;

export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];

/** A problem that the CLI explains to the user, without a stack. */
export class CliError extends Error {
  readonly exitCode: ExitCode;
  /** Lines under the title, such as what the provider said. */
  readonly details: string[];
  /** What to do next. The command gets a line of its own. */
  readonly fix?: { text: string; command?: string };

  constructor(
    title: string,
    options: {
      exitCode?: ExitCode;
      details?: string[];
      fix?: { text: string; command?: string };
      cause?: unknown;
    } = {},
  ) {
    super(title, { cause: options.cause });
    this.name = "CliError";
    this.exitCode = options.exitCode ?? ExitCode.Unchanged;
    this.details = options.details ?? [];
    this.fix = options.fix;
  }
}

const beforeChanges = new WeakSet<object>();

/**
 * Runs a step that comes before the first change. An error from it makes the
 * CLI exit with `ExitCode.Unchanged`, and say that nothing was changed. Wrap
 * only steps that can't create or change anything, including a state store or
 * a token.
 */
export async function withoutChanges<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    markUnchanged(error);
    throw error;
  }
}

/** Marks an error of a run that stopped before it changed anything. */
export function markUnchanged(error: unknown): void {
  if (typeof error === "object" && error !== null) beforeChanges.add(error);
}

/**
 * The error of a deploy that created the state store `name` before it stopped.
 * What stopped it can say that nothing was changed, and exit with that code.
 */
export function afterStoreCreated(error: unknown, name: string): unknown {
  const note = `The deploy had already created the state store ${name}`;
  if (error instanceof CliError) {
    return new CliError(error.message, {
      exitCode: ExitCode.Failed,
      details: [
        ...error.details.filter((line) => line !== "Nothing was changed"),
        note,
      ],
      fix: error.fix,
      cause: error,
    });
  }
  if (typeof error === "object" && error !== null) {
    storeCreated.set(error, note);
  }
  return error;
}

const storeCreated = new WeakMap<object, string>();

/** What `afterStoreCreated` adds to an error that isn't a `CliError`. */
export function storeCreatedNote(error: unknown): string | undefined {
  return typeof error === "object" && error !== null
    ? storeCreated.get(error)
    : undefined;
}

const shown = new WeakSet<object>();

/** Marks an error that the output of the run has already shown. */
export function markShown(error: unknown): void {
  if (typeof error === "object" && error !== null) shown.add(error);
}

export function wasShown(error: unknown): boolean {
  return typeof error === "object" && error !== null && shown.has(error);
}

/** The exit code for an error that a command threw. */
export function exitCodeOf(error: unknown): ExitCode {
  if (error instanceof CliError) return error.exitCode;
  if (storeCreatedNote(error)) return ExitCode.Failed;
  if (AwsTargetError.is(error) && error.changed === false) {
    return ExitCode.Unchanged;
  }
  return typeof error === "object" && error !== null && beforeChanges.has(error)
    ? ExitCode.Unchanged
    : ExitCode.Failed;
}
