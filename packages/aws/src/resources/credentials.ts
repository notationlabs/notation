import {
  GetCallerIdentityCommand,
  STSClient,
  type STSClientConfig,
} from "@aws-sdk/client-sts";
import type { CredentialProblem, ProviderAccount } from "@notation/core";
import { rememberAwsAccountId } from "./context";

type AwsCredentials = {
  region?: string;
  credentials?: STSClientConfig["credentials"];
};

export function providerCredentials(): AwsCredentials {
  // Leaving credentials unset uses the same SDK chain as the resource clients.
  return { region: process.env.AWS_REGION };
}

const login = {
  text: "Set AWS_PROFILE to a profile that works, or run:",
  command: "aws login",
};

export async function checkCredentials({
  region,
  credentials,
}: AwsCredentials): Promise<ProviderAccount | CredentialProblem> {
  if (!region?.trim()) {
    return {
      message: "AWS_REGION is not set",
      fix: {
        text: "Set AWS_REGION to your deployment region, for example:",
        command: "export AWS_REGION=eu-west-2",
      },
    };
  }

  let client: STSClient | undefined;
  try {
    client = new STSClient({ region, credentials });
    const { Account, Arn } = await client.send(
      new GetCallerIdentityCommand({}),
    );
    if (!Account) {
      return { message: "AWS returned no account ID", fix: login };
    }
    if (!credentials) rememberAwsAccountId(Account);
    return { name: "AWS", account: Account, region, as: Arn };
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "CredentialsProviderError") {
      return { message: "No AWS credentials found", fix: login };
    }
    if (name === "ExpiredToken" || name === "ExpiredTokenException") {
      return { message: "AWS credentials expired", fix: login };
    }
    if (
      [
        "InvalidClientTokenId",
        "SignatureDoesNotMatch",
        "UnrecognizedClientException",
      ].includes(name)
    ) {
      return { message: "AWS rejected the credentials", fix: login };
    }
    return {
      message: "Could not verify AWS credentials",
      fix: {
        text: "Check your connection and AWS_REGION, then test your login with:",
        command: "aws sts get-caller-identity",
      },
    };
  } finally {
    client?.destroy();
  }
}
