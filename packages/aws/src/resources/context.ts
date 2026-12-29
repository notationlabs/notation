import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { awsPartition } from "@notation/utils";
import { region } from "./config";

type Credentials = Awaited<ReturnType<STSClient["config"]["credentials"]>>;
type Session = { credentials: Credentials; accountId: string; arn: string };

/** The credentials work, but not for the region or the account of this run. */
export class AwsIdentityError extends Error {}

let source: STSClient | undefined;
let verified: Session | undefined;
let checking: Promise<Session> | undefined;
let expected: string | undefined;

// Let the SDK resolve profiles, roles and renewals. Give STS the resolved
// keys explicitly so it cannot pick another session while signing.
async function resolveSession(): Promise<Session> {
  const home = region();
  source ??= new STSClient({ region: home });
  const credentials = await source.config.credentials();
  if (
    verified &&
    credentials.accessKeyId === verified.credentials.accessKeyId &&
    credentials.secretAccessKey === verified.credentials.secretAccessKey &&
    credentials.sessionToken === verified.credentials.sessionToken
  ) {
    return { ...verified, credentials };
  }
  const client = new STSClient({ region: home, credentials });
  try {
    const { Account: accountId, Arn } = await client.send(
      new GetCallerIdentityCommand({}),
    );
    // Even a successful response must identify the caller before we bind a stage.
    if (!accountId || !/^\d{12}$/.test(accountId)) {
      throw new AwsIdentityError("AWS STS did not return a valid account ID.");
    }
    const caller = Arn?.split(":");
    if (
      !Arn ||
      caller?.[0] !== "arn" ||
      !caller[5] ||
      caller[1] !== awsPartition(home) ||
      caller[4] !== accountId
    ) {
      throw new AwsIdentityError(
        `AWS STS returned an inconsistent identity for ${home}.`,
      );
    }
    const checked = expected ?? verified?.accountId;
    if (checked && checked !== accountId) {
      throw new AwsIdentityError(
        `AWS credentials changed from account ${checked} to ${accountId}. Restore credentials for ${checked} and retry.`,
      );
    }
    return (verified = { credentials, accountId, arn: Arn });
  } finally {
    client.destroy();
  }
}

function session() {
  return (checking ??= resolveSession().finally(() => {
    checking = undefined;
  }));
}

/**
 * Refuses the credentials of every other account. For a process that works for
 * a CLI that has already checked the login.
 */
export function expectAwsAccount(accountId: string): void {
  expected = accountId;
  if (verified?.accountId !== accountId) verified = undefined;
}

export async function verifiedCredentials(): Promise<Credentials> {
  return (await session()).credentials;
}

export async function getAwsAccountId() {
  return (await session()).accountId;
}

/** Who the credentials of this run belong to. */
export async function getAwsIdentity() {
  const { accountId, arn } = await session();
  return { accountId, arn };
}
