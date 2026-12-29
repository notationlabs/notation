import {
  findReportedError,
  projectRoot,
  ResourcesFailedError,
  scrubError,
  UnobtainableCredentialError,
  type ReportedOperation,
} from "@notation/core";
import {
  CliError,
  ExitCode,
  exitCodeOf,
  storeCreatedNote,
  wasShown,
} from "./cli-error";
import { formatError, projectFrames } from "./format-error";
import type { Logger } from "./logger";
import { printProblem } from "./print-problem";
import { styler } from "./style";

/**
 * Runs a command and returns the exit code. The command can return a code of
 * its own.
 */
export async function runWithErrorHandling(
  fn: () => Promise<ExitCode | void>,
  opts: {
    logger: Logger;
    command: string;
    // Prints every error in full, with its stack.
    debug?: boolean;
  },
): Promise<ExitCode> {
  try {
    return (await fn()) ?? ExitCode.Ok;
  } catch (error: unknown) {
    printError(error, opts);
    const note = storeCreatedNote(error);
    if (note) opts.logger.error(`  ${note}`);
    const exitCode = exitCodeOf(error);
    if (
      exitCode === ExitCode.Unchanged &&
      !(error instanceof CliError) &&
      !String((error as Error).message).includes("Nothing was changed") &&
      ["deploy", "destroy"].includes(opts.command)
    ) {
      opts.logger.error("  Nothing was changed");
    }
    return exitCode;
  }
}

function printError(
  error: unknown,
  opts: { logger: Logger; command: string; debug?: boolean },
): void {
  if (error instanceof CliError && !opts.debug) {
    printProblem(error, opts.logger);
    return;
  }
  if (wasShown(error) && !opts.debug) {
    // The run doesn't show the commands that give deploy the credentials.
    if (UnobtainableCredentialError.is(error)) {
      opts.logger.error(`\n${(scrubError(error) as Error).message}`);
    }
    return;
  }
  if (error instanceof Error && error.name === "CredentialsProviderError") {
    logCredentialsHint(opts);
    return;
  }
  const scrubbed = scrubError(error);
  // `withDeployCommands` wraps a ResourcesFailedError in an error that adds
  // the commands to run, so the ResourcesFailedError can be the cause.
  const failures = [scrubbed, (scrubbed as Error | undefined)?.cause].find(
    ResourcesFailedError.is,
  );
  if (failures) {
    opts.logger.error(formatFailures(failures, opts));
    if (failures !== scrubbed) opts.logger.error((scrubbed as Error).message);
    if (
      failures.failed.some(
        (failure) => failure.name === "CredentialsProviderError",
      )
    ) {
      logCredentialsHint(opts);
    }
    return;
  }
  const reported = opts.debug ? undefined : findReportedError(scrubbed);
  if (!reported) {
    if (opts.debug) {
      opts.logger.error(scrubbed);
      return;
    }
    const style = styler(process.stderr);
    const [title, ...rest] = formatError(scrubbed, projectRoot()).split("\n");
    opts.logger.error(
      [`${style("red", "✗")} ${style("bold", title!)}`, ...rest].join("\n"),
    );
    return;
  }
  // The error event has printed the error. An error that wraps it adds
  // its own message, such as the commands to run.
  opts.logger.error(
    `\nnotation ${opts.command} stopped because ${describe(reported.reportedOperation)} failed.`,
  );
  if (reported !== scrubbed) opts.logger.error((scrubbed as Error).message);
}

function logCredentialsHint(opts: { logger: Logger; command: string }) {
  opts.logger.error(
    "\nAWS credentials not found.",
    "\n\nEnsure you have a default profile set up in ~/.aws/credentials.",
    `\n\nIf using another profile run AWS_PROFILE=otherProfile notation ${opts.command}.\n`,
  );
}

/** Names an operation and its target, such as `rotate privateKey of app`. */
function describe({ operation, credential, resourceId }: ReportedOperation) {
  return `${operation} ${credential ? `${credential} of ${resourceId}` : resourceId}`;
}

/**
 * Lists every failed and blocked resource. When an error event has already
 * printed a failure, the line names only the operation that failed.
 * Otherwise the line has the error message and the stack frames of files in
 * the project. With `debug`, each line has the whole stack instead.
 */
function formatFailures(
  error: ResourcesFailedError,
  { command, debug }: { command: string; debug?: boolean },
): string {
  const lines = [
    error.failed.length > 0
      ? `\nnotation ${command} stopped because these resources failed:`
      : `\nnotation ${command} stopped.`,
    ...error.failed.map(({ resourceId, message, stack, reportedOperation }) => {
      if (debug && stack) return `  ${resourceId}: ${indent(stack)}`;
      if (reportedOperation) {
        return `  ${resourceId}: ${describe(reportedOperation)} failed`;
      }
      const frames = stack ? projectFrames(stack, projectRoot()) : [];
      return `  ${resourceId}: ${indent([message, ...frames].join("\n"))}`;
    }),
  ];
  if (error.blocked.length > 0) {
    lines.push(
      `These resources were left as they are, because ${error.blockedReason}:`,
      ...error.blocked.map(
        ({ resourceId, after }) =>
          `  ${resourceId} (after ${after.join(", ")})`,
      ),
    );
  }
  return lines.join("\n");
}

/** Indents every line after the first, to stay under its resource. */
function indent(text: string): string {
  return text.replaceAll("\n", "\n    ");
}
