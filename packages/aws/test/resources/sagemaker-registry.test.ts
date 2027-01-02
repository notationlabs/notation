import { afterEach, beforeEach, expect, it } from "vitest";
import {
  SageMakerCodeRepository,
  SageMakerModelPackageGroup,
  SageMakerWorkteam,
} from "src/resources/sagemaker";
import { awsError } from "./fake-aws-deploy";
import { callsOf, fakeSageMaker } from "./fake-sagemaker";

let fake: ReturnType<typeof fakeSageMaker>;
beforeEach(() => {
  fake = fakeSageMaker([
    SageMakerCodeRepository,
    SageMakerModelPackageGroup,
    SageMakerWorkteam,
  ]);
});
afterEach(() => fake.restore());

const secret = (name: string) =>
  `arn:aws:secretsmanager:us-west-2:123456789012:secret:${name}`;
const url = "https://example.com/shop.git";
const deployRepository = (GitConfig: object, config: object = {}) =>
  fake.deploy(
    () =>
      void new SageMakerCodeRepository("code", {
        config: {
          CodeRepositoryName: "shop",
          GitConfig: GitConfig as any,
          ...config,
        },
      }),
  );
const deployGroup = (config: object = {}) =>
  fake.deploy(
    () =>
      void new SageMakerModelPackageGroup("models", {
        config: { ModelPackageGroupName: "shop", ...config },
      }),
  );
const members = (UserGroup: string) => [
  { CognitoMemberDefinition: { UserPool: "pool", UserGroup, ClientId: "app" } },
];
const deployTeam = (config: object = {}) =>
  fake.deploy(
    () =>
      void new SageMakerWorkteam("team", {
        config: {
          WorkteamName: "labels",
          Description: "Labels photos",
          MemberDefinitions: members("staff"),
          ...config,
        },
      }),
  );

it("changes only the secret of a code repository", async () => {
  await deployRepository({ RepositoryUrl: url, SecretArn: secret("a") });
  fake.stores.CodeRepository.get("shop")!.GitConfig.Branch = "main";
  await deployRepository({ RepositoryUrl: url, SecretArn: secret("a") });
  expect(callsOf(fake.takeWrites())).toEqual(["CreateCodeRepository"]);
  await deployRepository({ RepositoryUrl: url, SecretArn: secret("b") });
  expect(fake.takeWrites()).toEqual([
    [
      "UpdateCodeRepository",
      { CodeRepositoryName: "shop", GitConfig: { SecretArn: secret("b") } },
    ],
  ]);
  await expect(
    deployRepository({ RepositoryUrl: `${url}2`, SecretArn: secret("b") }),
  ).rejects.toThrow(/can't change GitConfig\.RepositoryUrl/);
  await expect(deployRepository({ RepositoryUrl: url })).rejects.toThrow(
    /GitConfig\.SecretArn/,
  );
  expect(fake.takeWrites()).toEqual([]);
});

it.each([
  ["https://me:hunter2@example.com/shop.git", secret("a")],
  ["https://example.com/shop.git?token=hunter2", secret("a")],
  [url, "hunter2"],
])("refuses a credential in a code repository", async (RepositoryUrl, arn) => {
  const error = await deployRepository({ RepositoryUrl, SecretArn: arn }).catch(
    (reason) => reason,
  );
  expect(error).toBeInstanceOf(Error);
  expect(error.message).toMatch(/Secrets Manager/);
  expect(error.message).not.toContain("hunter2");
  expect(fake.takeWrites()).toEqual([]);
});

it("creates a code repository again that is no longer listed", async () => {
  await deployRepository({ RepositoryUrl: url });
  fake.takeWrites();
  fake.stores.CodeRepository.clear();
  for (const name of ["shop-1", "shop-2"]) {
    fake.stores.CodeRepository.set(name, { CodeRepositoryName: name });
  }
  await deployRepository({ RepositoryUrl: url });
  expect(callsOf(fake.takeWrites())).toEqual(["CreateCodeRepository"]);
});

it("changes only the tags of a model package group", async () => {
  fake.states.push("Pending", "InProgress");
  await deployGroup({ Tags: { a: "1" } });
  expect(callsOf(fake.takeWrites())).toEqual(["CreateModelPackageGroup"]);
  await deployGroup({ Tags: { a: "2" } });
  expect(callsOf(fake.takeWrites())).toEqual(["AddTags"]);
  await expect(
    deployGroup({ Tags: { a: "2" }, ModelPackageGroupDescription: "New" }),
  ).rejects.toThrow(/can't change ModelPackageGroupDescription/);
  expect(fake.takeWrites()).toEqual([]);
});

it("waits until a model package group is gone", async () => {
  await deployGroup();
  fake.takeWrites();
  fake.states.push("Completed", "Deleting", "GONE");
  await fake.destroy();
  expect(callsOf(fake.takeWrites())).toEqual(["DeleteModelPackageGroup"]);
});

it("updates a work team with the settings that config leaves out", async () => {
  await deployTeam();
  fake.stores.Workteam.get("labels")!.NotificationConfiguration = {
    NotificationTopicArn: "topic",
  };
  fake.takeWrites();
  await deployTeam();
  expect(fake.takeWrites()).toEqual([]);
  await deployTeam({ MemberDefinitions: members("owners") });
  expect(fake.takeWrites()).toEqual([
    [
      "UpdateWorkteam",
      {
        WorkteamName: "labels",
        Description: "Labels photos",
        MemberDefinitions: members("owners"),
        NotificationConfiguration: { NotificationTopicArn: "topic" },
      },
    ],
  ]);
});

it("keeps an access restriction that someone else added to a team", async () => {
  const access = (constraints: object) => ({
    WorkerAccessConfiguration: {
      S3Presign: { IamPolicyConstraints: constraints },
    },
  });
  await deployTeam(access({ SourceIp: "Disabled" }));
  Object.assign(
    fake.stores.Workteam.get("labels")!,
    access({ SourceIp: "Disabled", VpcSourceIp: "Enabled" }),
  );
  fake.takeWrites();
  await deployTeam(access({ SourceIp: "Enabled" }));
  expect(fake.takeWrites()).toEqual([
    [
      "UpdateWorkteam",
      {
        WorkteamName: "labels",
        Description: "Labels photos",
        MemberDefinitions: members("staff"),
        ...access({ SourceIp: "Enabled", VpcSourceIp: "Enabled" }),
      },
    ],
  ]);
});

it("refuses a team with the name, and a removed setting", async () => {
  const config = { NotificationConfiguration: { NotificationTopicArn: "t" } };
  fake.stores.Workteam.set("labels", { WorkteamName: "labels" });
  await expect(deployTeam(config)).rejects.toThrow(/Refusing to take over/);
  fake.stores.Workteam.clear();
  await deployTeam(config);
  fake.takeWrites();
  await expect(deployTeam()).rejects.toThrow(
    /Set NotificationConfiguration to the value/,
  );
  expect(fake.takeWrites()).toEqual([]);
});

it("keeps the record of a team that SageMaker doesn't delete", async () => {
  await deployTeam();
  fake.failures.DeleteWorkteam = [
    awsError("ResourceInUse", "A labeling job uses it."),
  ];
  await expect(fake.destroy()).rejects.toThrow();
  expect(JSON.stringify(fake.events)).toContain("A labeling job uses it.");
  fake.takeWrites();
  await fake.destroy();
  expect(callsOf(fake.takeWrites())).toEqual(["DeleteWorkteam"]);
});
