import type { CliError } from "./cli-error";
import type { Logger } from "./logger";
import { styler } from "./style";

/** Prints a problem with its title first and the command to run next last. */
export function printProblem(error: CliError, logger: Logger): void {
  const style = styler(process.stderr);
  const lines = [
    `${style("red", "✗")} ${style("bold", error.message)}`,
    ...error.details.map((line) => `  ${line}`),
  ];
  if (error.fix) {
    lines.push("", error.fix.text);
    if (error.fix.command) lines.push(`  ${style("cyan", error.fix.command)}`);
  }
  logger.error(lines.join("\n"));
}
