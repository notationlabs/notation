import type { CredentialProblem, ProviderAccount } from "@notation/core";
import { CloudflareApiError, verifyToken } from "src/api/client";

type CloudflareCredentials = { account?: string; token?: string };

export function providerCredentials(): CloudflareCredentials {
  return {
    account: process.env.CLOUDFLARE_ACCOUNT_ID,
    token: process.env.CLOUDFLARE_API_TOKEN,
  };
}

const setToken = {
  text: "Run this command, paste an active API token and press Enter:",
  command: "read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN",
};

function rejected(error: unknown) {
  return (
    error instanceof CloudflareApiError &&
    (error.status === 401 ||
      error.status === 403 ||
      (error.status < 500 && (error.hasCode(1000) || error.hasCode(10000))))
  );
}

async function tokenStatus(account: string, token: string) {
  const accountPath = `/accounts/${encodeURIComponent(account)}/tokens/verify`;
  if (token.startsWith("cfat_")) return verifyToken(accountPath, token);

  try {
    return await verifyToken("/user/tokens/verify", token);
  } catch (error) {
    // Older user and account tokens have the same format.
    // https://developers.cloudflare.com/fundamentals/api/get-started/token-formats/
    if (
      token.startsWith("cfut_") ||
      token.startsWith("cfoat_") ||
      !rejected(error)
    ) {
      throw error;
    }
    return verifyToken(accountPath, token);
  }
}

export async function checkCredentials({
  account,
  token,
}: CloudflareCredentials): Promise<ProviderAccount | CredentialProblem> {
  if (!account?.trim()) {
    return {
      message: "CLOUDFLARE_ACCOUNT_ID is not set",
      fix: {
        text: "Run this command, paste the account ID from the Cloudflare dashboard and press Enter:",
        command:
          "read -r CLOUDFLARE_ACCOUNT_ID && export CLOUDFLARE_ACCOUNT_ID",
      },
    };
  }
  if (!token?.trim()) {
    return { message: "CLOUDFLARE_API_TOKEN is not set", fix: setToken };
  }

  try {
    const status = await tokenStatus(account, token);
    if (status === "active") return { name: "Cloudflare", account };
    if (status) {
      return { message: "The Cloudflare API token is inactive", fix: setToken };
    }
  } catch (error) {
    if (rejected(error)) {
      return { message: "Cloudflare rejected the API token", fix: setToken };
    }
  }
  return {
    message: "Could not verify the Cloudflare API token",
    fix: {
      text: "Check your connection and Cloudflare's service status, then retry. To see it, run:",
      command: "curl https://www.cloudflarestatus.com/api/v2/status.json",
    },
  };
}
