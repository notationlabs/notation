import { expect, it, vi } from "vitest";
import {
  expectAwsAccount,
  getAwsAccountId,
  verifiedCredentials,
} from "src/resources/context";

const source = vi.hoisted(() => ({
  token: "initial",
  account: "111111111111",
  signed: [] as string[],
}));

vi.mock("@aws-sdk/client-sts", () => ({
  GetCallerIdentityCommand: class {},
  STSClient: class {
    constructor(readonly options: { credentials?: { sessionToken: string } }) {}
    config = {
      credentials: async () => ({
        accessKeyId: "example",
        secretAccessKey: "example",
        sessionToken: source.token,
      }),
    };
    async send() {
      source.signed.push(this.options.credentials!.sessionToken);
      return {
        Account: source.account,
        Arn: `arn:aws:sts::${source.account}:assumed-role/test/run`,
      };
    }
    destroy() {}
  },
}));

it("checks each signing session once and refuses a renewal in another account", async () => {
  const account = source.account;
  expect(await getAwsAccountId()).toBe(account);
  expect((await verifiedCredentials()).sessionToken).toBe("initial");

  source.token = "renewed";
  const [keys, identity] = await Promise.all([
    verifiedCredentials(),
    getAwsAccountId(),
  ]);
  expect(keys.sessionToken).toBe("renewed");
  expect(identity).toBe(account);

  source.token = "other";
  source.account = "222222222222";
  await expect(verifiedCredentials()).rejects.toThrow("222222222222");
  expect(source.signed).toEqual(["initial", "renewed", "other"]);

  source.token = "restored";
  source.account = account;
  expect((await verifiedCredentials()).sessionToken).toBe("restored");
});

it("refuses every account but the expected one, also after it has used another", async () => {
  source.account = "111111111111";
  source.token = "first";
  await verifiedCredentials();
  expectAwsAccount("333333333333");
  await expect(verifiedCredentials()).rejects.toThrow(
    "AWS credentials changed from account 333333333333 to 111111111111",
  );
  source.account = "333333333333";
  expect(await getAwsAccountId()).toBe("333333333333");
});
