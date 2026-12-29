import {
  GetCallerIdentityCommand,
  STSClient,
  type STSClientConfig,
} from "@aws-sdk/client-sts";
import type { CredentialProblem, ProviderAccount } from "@notation/core";
import { AwsIdentityError, getAwsIdentity } from "./context";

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

const identity = {
  text: "Check your connection and AWS_REGION, then test your login with:",
  command: "aws sts get-caller-identity",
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

  try {
    // The clients and the check of the stage's target use the same session,
    // so one request to STS serves them all.
    if (!credentials && region === process.env.AWS_REGION) {
      const { accountId, arn } = await getAwsIdentity();
      return { name: "AWS", account: accountId, region, as: arn };
    }
    const { Account, Arn } = await callerIdentity({ region, credentials });
    if (!Account) {
      return { message: "AWS returned no account ID", fix: login };
    }
    return { name: "AWS", account: Account, region, as: Arn };
  } catch (error) {
    if (error instanceof AwsIdentityError) {
      return { message: error.message, fix: identity };
    }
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
      fix: identity,
    };
  }
}

async function callerIdentity(config: STSClientConfig) {
  const client = new STSClient(config);
  try {
    return await client.send(new GetCallerIdentityCommand({}));
  } finally {
    client.destroy();
  }
}
