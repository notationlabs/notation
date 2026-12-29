import { GetCallerIdentityCommand } from "@aws-sdk/client-sts";
import { stsClient } from "src/resources/utils/aws-clients";

let accountId: Promise<string> | undefined;

// API Gateway needs the same account for its source ARNs.
export function rememberAwsAccountId(account: string) {
  accountId = Promise.resolve(account);
}

export const getAwsAccountId = (): Promise<string> => {
  accountId ??= stsClient()
    .send(new GetCallerIdentityCommand({}))
    .then((response) => response.Account!)
    .catch((error) => {
      accountId = undefined;
      throw error;
    });
  return accountId;
};
