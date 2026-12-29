import { projectProvider, scrubError } from "@notation/core";
import { redirectStdoutToStderr } from "./stdio";

/**
 * Prints the credentials that the AWS SDK finds for the app. The Blood CLI
 * reads them from a pipe. If the SDK finds none, prints `{ error }` with its
 * reason.
 */
export async function awsCredentials() {
  if (process.stdout.isTTY) {
    throw new Error("Refusing to print AWS credentials to a terminal.");
  }
  const { write } = redirectStdoutToStderr();
  try {
    const { processCredentials } = await projectProvider(
      "@notation/aws/credentials",
    );
    write(JSON.stringify(await processCredentials()));
  } catch (error) {
    const { message } = scrubError(error) as Error;
    write(JSON.stringify({ error: message }));
  }
}
