import { AwsTargetError } from "@notation/core";
import { createInterface } from "node:readline/promises";
import { CliError } from "./cli-error";

/**
 * Runs `run`, and once more with the target that the user types if state
 * doesn't say where the AWS resources are. The question comes after `run`
 * has released the deployment, and the second run checks everything again.
 * Without a terminal, the error says which flag to pass.
 */
export async function withConfirmedTarget<T>(
  confirmed: string | undefined,
  run: (confirmed?: string) => Promise<T>,
): Promise<T> {
  try {
    return await run(confirmed);
  } catch (error) {
    if (!AwsTargetError.is(error) || !error.confirm || !canAsk()) throw error;
    process.stderr.write(`${error.message}\n`);
    const answer = await ask(`To confirm it now, type ${error.confirm}: `);
    if (answer !== error.confirm) {
      throw new CliError("The target was not confirmed", {
        details: ["Nothing was changed"],
      });
    }
    return run(answer);
  }
}

function canAsk(): boolean {
  return Boolean(
    process.stdin.isTTY && process.stderr.isTTY && !process.env.CI,
  );
}

async function ask(question: string): Promise<string> {
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    return (await terminal.question(question)).trim();
  } finally {
    terminal.close();
  }
}
