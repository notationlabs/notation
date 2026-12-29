import { STSClient } from "@aws-sdk/client-sts";
import { region } from "src/resources/config";

/**
 * Returns the credentials that the AWS clients of the resources use, in the
 * format that `credential_process` prints:
 * https://docs.aws.amazon.com/sdkref/latest/guide/feature-process-credentials.html
 */
export async function processCredentials() {
  const { config } = new STSClient({ region: region() });
  const { accessKeyId, secretAccessKey, sessionToken, expiration } =
    await config.credentials();
  return {
    Version: 1,
    AccessKeyId: accessKeyId,
    SecretAccessKey: secretAccessKey,
    SessionToken: sessionToken,
    Expiration: expiration?.toISOString(),
  };
}
