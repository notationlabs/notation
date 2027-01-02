import { createRequire } from "node:module";
import { beforeEach, expect, it } from "vitest";
import {
  SecretsManagerResourcePolicy,
  SecretsManagerSecret,
} from "src/resources/secrets-manager";
import { refusal, useFakeAws } from "../fake-aws";

const require = createRequire(import.meta.url);
const { SecretsManagerClient } = createRequire(
  require.resolve("@notation/blueprints-aws-secrets-manager"),
)("@aws-sdk/client-secrets-manager");

const SecretARN =
  "arn:aws:secretsmanager:us-west-2:123456789012:secret:shop-a1b2c3";
let secret: { policy?: string } | undefined;
let afterPut: () => void;

const existing = () => {
  if (!secret) throw refusal("ResourceNotFoundException");
  return secret;
};
const aws = useFakeAws({
  client: SecretsManagerClient,
  classes: [SecretsManagerResourcePolicy, SecretsManagerSecret],
  answers: {
    GetResourcePolicy: () => ({
      ARN: SecretARN,
      Name: "shop",
      ResourcePolicy: existing().policy,
    }),
    PutResourcePolicy({ ResourcePolicy }) {
      existing().policy = ResourcePolicy;
      afterPut();
    },
    DeleteResourcePolicy() {
      existing().policy = undefined;
    },
  },
});

beforeEach(() => {
  secret = {};
  afterPut = () => {};
});

const allow = (Principal: string) => ({
  Version: "2012-10-17" as const,
  Statement: [
    {
      Effect: "Allow" as const,
      Principal: { AWS: Principal },
      Action: "secretsmanager:GetSecretValue",
      Resource: "*",
    },
  ],
});
const ours = allow("123456789012");
const deploy = (options: { arn?: string; BlockPublicPolicy?: boolean } = {}) =>
  aws.deploy(() => {
    const { arn = SecretARN, ...rest } = options;
    new SecretsManagerResourcePolicy("policy", {
      config: { SecretARN: arn, ResourcePolicy: ours, ...rest },
    });
  });

it("repairs drift, but ignores another form of the same policy", async () => {
  await deploy();
  expect(aws.calls.at(-2)).toEqual([
    "PutResourcePolicy",
    expect.objectContaining({ SecretId: SecretARN, BlockPublicPolicy: true }),
  ]);
  const [statement] = ours.Statement;
  secret!.policy = JSON.stringify(
    {
      Statement: {
        ...statement,
        Principal: { AWS: "arn:aws:iam::123456789012:root" },
        Action: ["secretsmanager:GetSecretValue"],
      },
      Version: "2012-10-17",
    },
    null,
    2,
  );
  await deploy();
  expect(aws.writes()).toEqual(["PutResourcePolicy"]);
  secret!.policy = JSON.stringify(allow("*"));
  await deploy();
  expect(JSON.parse(secret!.policy)).toEqual(ours);
  await aws.destroy();
  expect(secret!.policy).toBeUndefined();
});

it("refuses a secret that already has a policy, and keeps it", async () => {
  const theirs = JSON.stringify(allow("999999999999"));
  secret!.policy = theirs;
  await expect(deploy()).rejects.toThrow("already has a policy");
  await aws.destroy();
  expect(aws.writes()).toEqual([]);
  expect(secret!.policy).toBe(theirs);
});

it("doesn't take over the policy of an interrupted create", async () => {
  afterPut = () => {
    throw refusal("InternalServiceError", 500);
  };
  await expect(deploy()).rejects.toThrow();
  afterPut = () => {};
  await expect(deploy()).rejects.toThrow();
  expect(aws.writes()).toEqual(["PutResourcePolicy"]);
});

it("refuses a part of the secret's ARN before it writes", async () => {
  await expect(deploy({ arn: SecretARN.slice(0, -7) })).rejects.toThrow(
    `Expected the whole ARN of the secret, ${SecretARN}`,
  );
  expect(aws.writes()).toEqual([]);
});

it("allows a public policy only when config says so", async () => {
  await deploy();
  await deploy({ BlockPublicPolicy: false });
  const puts = aws.calls.filter(([name]) => name === "PutResourcePolicy");
  expect(puts.map(([, input]) => input.BlockPublicPolicy)).toEqual([
    true,
    false,
  ]);
});

it("counts as gone when the secret is gone", async () => {
  await deploy();
  secret = undefined;
  await aws.destroy();
  expect(aws.writes()).toEqual(["PutResourcePolicy", "DeleteResourcePolicy"]);
});
