import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { providerCredentials } from "src/resources/credentials";

let checkCredentials: typeof import("src/resources/credentials").checkCredentials;
let getAwsAccountId: typeof import("src/resources/context").getAwsAccountId;

beforeEach(async () => {
  // The session of a run is kept in the module.
  vi.resetModules();
  ({ checkCredentials } = await import("src/resources/credentials"));
  ({ getAwsAccountId } = await import("src/resources/context"));
  vi.stubEnv("AWS_REGION", "eu-west-2");
  vi.stubEnv("AWS_ACCESS_KEY_ID", "id");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "secret");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const sts: {
  send(command: GetCallerIdentityCommand): Promise<typeof identity>;
} = STSClient.prototype;
const identity: { Account?: string; Arn?: string } = {
  Account: "123456789012",
  Arn: "arn:aws:iam::123456789012:user/dev",
};

it("shares the account from STS with API Gateway during the run", async () => {
  const send = vi.spyOn(sts, "send").mockResolvedValue(identity);
  await expect(checkCredentials(providerCredentials())).resolves.toEqual({
    name: "AWS",
    account: identity.Account,
    as: identity.Arn,
    region: "eu-west-2",
  });
  expect(await getAwsAccountId()).toBe(identity.Account);
  expect(send).toHaveBeenCalledExactlyOnceWith(
    expect.any(GetCallerIdentityCommand),
  );
});

it("checks the credentials supplied by the caller", async () => {
  const credentials = { accessKeyId: "id", secretAccessKey: "secret" };
  const send = vi.spyOn(sts, "send").mockResolvedValue(identity);
  const result = await checkCredentials({ region: "us-east-1", credentials });
  expect(result).toMatchObject({
    account: identity.Account,
    region: "us-east-1",
  });
  expect(JSON.stringify(result)).not.toContain("secret");
  const client = send.mock.contexts[0] as STSClient;
  await expect(client.config.credentials()).resolves.toMatchObject(credentials);
});

it("refuses an identity from another partition", async () => {
  vi.spyOn(sts, "send").mockResolvedValue({
    ...identity,
    Arn: "arn:aws-cn:iam::123456789012:user/dev",
  });
  await expect(checkCredentials(providerCredentials())).resolves.toMatchObject({
    message: "AWS STS returned an inconsistent identity for eu-west-2.",
  });
});

it("asks for the region before calling STS", async () => {
  vi.stubEnv("AWS_REGION", undefined);
  const send = vi.spyOn(sts, "send").mockRejectedValue(new Error());
  await expect(checkCredentials(providerCredentials())).resolves.toMatchObject({
    message: "AWS_REGION is not set",
    fix: { command: expect.stringContaining("export AWS_REGION=") },
  });
  expect(send).not.toHaveBeenCalled();
});

it.each([
  ["CredentialsProviderError", "No AWS credentials found", "aws login"],
  ["ExpiredToken", "AWS credentials expired", "aws login"],
  ["InvalidClientTokenId", "AWS rejected the credentials", "aws login"],
  [
    "TimeoutError",
    "Could not verify AWS credentials",
    "aws sts get-caller-identity",
  ],
])(
  "reports %s without including SDK diagnostics",
  async (name, message, command) => {
    vi.spyOn(sts, "send").mockRejectedValue(
      Object.assign(new Error("secret"), { name }),
    );
    const result = await checkCredentials(providerCredentials());
    expect(result).toMatchObject({ message, fix: { command } });
    expect(JSON.stringify(result)).not.toContain("secret");
  },
);
