import { afterEach, beforeEach, expect, it } from "vitest";
import {
  SageMakerApp,
  SageMakerDomain,
  SageMakerSpace,
} from "src/resources/sagemaker";
import { awsError } from "./fake-aws-deploy";
import { callsOf, fakeSageMaker } from "./fake-sagemaker";

let fake: ReturnType<typeof fakeSageMaker>;
beforeEach(() => {
  fake = fakeSageMaker([SageMakerDomain, SageMakerSpace, SageMakerApp]);
});
afterEach(() => fake.restore());

const role = "arn:aws:iam::123456789012:role/studio";
const declareDomain = (config: object = {}) =>
  new SageMakerDomain("domain", {
    config: {
      DomainName: "shop",
      AuthMode: "IAM",
      DefaultUserSettings: { ExecutionRole: role },
      ...config,
    },
  });
const deployDomain = (config?: object) =>
  fake.deploy(() => void declareDomain(config));

const volume = (size: number) => ({
  SpaceStorageSettings: { EbsStorageSettings: { EbsVolumeSizeInGb: size } },
});
const deploySpace = (config: object = {}) =>
  fake.deploy(
    () =>
      void new SageMakerSpace("space", {
        config: { DomainId: "d-1", SpaceName: "team", ...config },
      }),
  );
const deployApp = (config: object = {}) =>
  fake.deploy(
    () =>
      void new SageMakerApp("app", {
        config: {
          DomainId: "d-1",
          SpaceName: "team",
          AppType: "JupyterLab",
          AppName: "default",
          ...config,
        },
      }),
  );

it("creates a domain, then changes nothing", async () => {
  fake.states.push("Pending", "Pending");
  const config = { Tags: { team: "shop" }, TagPropagation: "ENABLED" };
  await deployDomain(config);
  expect(fake.takeWrites()).toEqual([
    [
      "CreateDomain",
      expect.objectContaining({
        DomainName: "shop",
        DefaultUserSettings: { ExecutionRole: role },
        Tags: [{ Key: "team", Value: "shop" }],
      }),
    ],
  ]);
  await deployDomain(config);
  expect(fake.takeWrites()).toEqual([]);
});

it("keeps the files of the users when it deletes a domain", async () => {
  await deployDomain();
  fake.takeWrites();
  fake.states.push("InService", "Deleting", "GONE");
  await fake.destroy();
  expect(fake.takeWrites()).toEqual([
    [
      "DeleteDomain",
      { DomainId: "d-1", RetentionPolicy: { HomeEfsFileSystem: "Retain" } },
    ],
  ]);
});

it("says what to delete first when SageMaker refuses to delete a domain", async () => {
  await deployDomain();
  fake.failures.DeleteDomain = [awsError("ResourceInUse", "It has apps.")];
  await expect(fake.destroy()).rejects.toThrow();
  expect(JSON.stringify(fake.events)).toMatch(
    /It has apps\. Delete the apps, the spaces and the user profiles/,
  );
  expect(fake.stores.Domain.size).toBe(1);
});

it("doesn't create a second domain after an interrupted create", async () => {
  fake.failures["CreateDomain:reply"] = [
    awsError("AccessDeniedException", "Lost", 403),
  ];
  await expect(deployDomain()).rejects.toThrow();
  fake.stores.Domain.set("d-0", { DomainId: "d-0", DomainName: "other" });
  await expect(deployDomain()).rejects.toThrow(/because d-1 has this name/);
  expect(callsOf(fake.takeWrites())).toEqual(["CreateDomain"]);
});

it("updates only the settings that change, with what others set", async () => {
  await deployDomain({
    DomainSettings: {
      RStudioServerProDomainSettings: { DomainExecutionRoleArn: role },
    },
  });
  fake.takeWrites();
  const live = fake.stores.Domain.get("d-1")!;
  live.DomainSettings.DockerSettings = { EnableDockerAccess: "ENABLED" };
  await deployDomain({
    DomainSettings: {
      RStudioServerProDomainSettings: {
        DomainExecutionRoleArn: `${role}-2`,
      },
    },
  });
  expect(fake.takeWrites()).toEqual([
    [
      "UpdateDomain",
      {
        DomainId: "d-1",
        DomainSettingsForUpdate: {
          DockerSettings: { EnableDockerAccess: "ENABLED" },
          RStudioServerProDomainSettingsForUpdate: {
            DomainExecutionRoleArn: `${role}-2`,
          },
        },
      },
    ],
  ]);
});

it.each([
  ["DomainName", { DomainName: "shop-2" }, /can't change DomainName/],
  ["KmsKeyId", { KmsKeyId: "key" }, /can't change KmsKeyId/],
  ["VpcId", { VpcId: "vpc-2" }, /can't change VpcId/],
  ["a setting", { VpcId: undefined }, /Set VpcId to the value that you want/],
  [
    "the file system",
    { HomeEfsFileSystemCreation: "Disabled" },
    /can't turn off the file system/,
  ],
])(
  "refuses a change or a removal of %s of a domain",
  async (_, config, why) => {
    await deployDomain({ VpcId: "vpc-1" });
    fake.takeWrites();
    await expect(deployDomain({ VpcId: "vpc-1", ...config })).rejects.toThrow(
      why,
    );
    expect(fake.takeWrites()).toEqual([]);
  },
);

it("refuses credentials in the URL of a repository", async () => {
  const settings = (RepositoryUrl: string) => ({
    DefaultUserSettings: {
      ExecutionRole: role,
      JupyterLabAppSettings: { CodeRepositories: [{ RepositoryUrl }] },
    },
  });
  await expect(
    deployDomain(settings("https://me:hunter2@example.com/shop.git")),
  ).rejects.toThrow(/without a user name, a password or a query/);
  expect(fake.takeWrites()).toEqual([]);
  await deployDomain(settings("https://example.com/shop.git"));
});

it("grows the volume of a space, and never sends its app type", async () => {
  const settings = (size: number) => ({
    SpaceSettings: { AppType: "JupyterLab", ...volume(size) },
  });
  await deploySpace(settings(10));
  fake.takeWrites();
  await deploySpace(settings(10));
  expect(fake.takeWrites()).toEqual([]);
  await deploySpace(settings(20));
  expect(fake.takeWrites()).toEqual([
    [
      "UpdateSpace",
      { DomainId: "d-1", SpaceName: "team", SpaceSettings: volume(20) },
    ],
  ]);
  await expect(deploySpace(settings(5))).rejects.toThrow(
    /Set EbsVolumeSizeInGb to 20 or more/,
  );
  await expect(
    deploySpace({ SpaceSettings: { AppType: "CodeEditor", ...volume(20) } }),
  ).rejects.toThrow(/can't change SpaceSettings\.AppType/);
  await expect(
    deploySpace({ SpaceSettings: { AppType: "JupyterLab" } }),
  ).rejects.toThrow(/SpaceStorageSettings/);
  expect(fake.takeWrites()).toEqual([]);
});

it("doesn't shrink a volume that someone else grew", async () => {
  await deploySpace({ SpaceSettings: volume(10) });
  fake.takeWrites();
  fake.stores.Space.get("d-1/team")!.SpaceSettings = volume(50);
  await expect(deploySpace({ SpaceSettings: volume(10) })).rejects.toThrow(
    /Set EbsVolumeSizeInGb to 50 or more/,
  );
  expect(fake.takeWrites()).toEqual([]);
});

it("reports a space whose update failed", async () => {
  await deploySpace({ SpaceDisplayName: "Team" });
  fake.takeWrites();
  const live = fake.stores.Space.get("d-1/team")!;
  live.FailureReason = "Apps are running.";
  Object.defineProperty(live, "SpaceDisplayName", {
    get: () => "Team",
    set: () => void (live.Status = "Update_Failed"),
    enumerable: true,
  });
  await expect(deploySpace({ SpaceDisplayName: "Shop" })).rejects.toThrow(
    /Update_Failed .*Apps are running\./,
  );
  expect(callsOf(fake.takeWrites())).toEqual(["UpdateSpace"]);
});

it("starts an app, and starts it again after SageMaker lists it as deleted", async () => {
  fake.states.push("Pending");
  await deployApp();
  expect(fake.takeWrites()).toEqual([
    [
      "CreateApp",
      expect.objectContaining({
        DomainId: "d-1",
        SpaceName: "team",
        UserProfileName: undefined,
      }),
    ],
  ]);
  await deployApp();
  expect(fake.takeWrites()).toEqual([]);
  [...fake.stores.App.values()][0]!.Status = "Deleted";
  await deployApp();
  expect(callsOf(fake.takeWrites())).toEqual(["CreateApp"]);
});

it("takes an app as deleted once SageMaker says so", async () => {
  await deployApp();
  fake.takeWrites();
  fake.states.push("InService", "Deleting", "Deleted");
  await fake.destroy();
  expect(callsOf(fake.takeWrites())).toEqual(["DeleteApp"]);
});

it("refuses an app with two owners, without one, or that exists", async () => {
  await expect(deployApp({ UserProfileName: "ada" })).rejects.toThrow(
    /Set either UserProfileName or SpaceName/,
  );
  await expect(deployApp({ SpaceName: undefined })).rejects.toThrow(
    /Set either UserProfileName or SpaceName/,
  );
  fake.stores.App.set("d-1//team/JupyterLab/default", { Status: "InService" });
  await expect(deployApp()).rejects.toThrow(/Refusing to take over/);
  expect(fake.takeWrites()).toEqual([]);
});
