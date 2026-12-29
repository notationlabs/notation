import { checkProviders, CredentialCheckError } from "@notation/core";
import { redirectStdoutToStderr } from "./stdio";

export async function bloodAccounts(providers: string[]) {
  const { write, restore } = redirectStdoutToStderr();
  try {
    write(
      JSON.stringify({ accounts: await checkProviders(new Set(providers)) }),
    );
  } catch (error) {
    if (!(error instanceof CredentialCheckError)) throw error;
    write(JSON.stringify({ message: error.message, fix: error.fix }));
  } finally {
    restore();
  }
}
