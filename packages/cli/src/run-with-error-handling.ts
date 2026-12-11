import {
  findReportedError,
  projectRoot,
  ResourcesFailedError,
  scrubError,
  type ReportedOperation,
} from "@notation/core";
import { formatError, projectFrames } from "./format-error";
import type { Logger } from "./logger";

export async function runWithErrorHandling(
  fn: () => Promise<unknown>,
  opts: {
    logger: Logger;
    command: string;
    // Prints every error in full, with its stack.
    debug?: boolean;
  },
): Promise<0 | 1> {
  try {
    await fn();
    return 0;
  } catch (error: unknown) {
    if (error instanceof Error && error.name === "CredentialsProviderError") {
      logCredentialsHint(opts);
      return 1;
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
      return 1;
    }
    const reported = opts.debug ? undefined : findReportedError(scrubbed);
    if (!reported) {
      opts.logger.error(
        opts.debug ? scrubbed : formatError(scrubbed, projectRoot()),
      );
      return 1;
    }
    // The error event has printed the error. An error that wraps it adds
    // its own message, such as the commands to run.
    opts.logger.error(
      `\nnotation ${opts.command} stopped because ${describe(reported.reportedOperation)} failed.`,
    );
    if (reported !== scrubbed) opts.logger.error((scrubbed as Error).message);
    return 1;
  }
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
