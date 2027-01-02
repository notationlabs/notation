import { afterEach, beforeEach, expect, it } from "vitest";
import { SageMakerNotebookInstance } from "src/resources/sagemaker";
import { callsOf, fakeSageMaker } from "./fake-sagemaker";

let fake: ReturnType<typeof fakeSageMaker>;
beforeEach(() => {
  fake = fakeSageMaker([SageMakerNotebookInstance]);
});
afterEach(() => fake.restore());

const deploy = (config: object = {}) =>
  fake.deploy(
    () =>
      void new SageMakerNotebookInstance("notebook", {
        config: {
          NotebookInstanceName: "shop",
          InstanceType: "ml.t3.medium",
          RoleArn: "arn:aws:iam::123456789012:role/notebook",
          ...config,
        },
      }),
  );
const live = () => fake.stores.NotebookInstance.get("shop")!;
const stop = () => {
  live().NotebookInstanceStatus = "Stopped";
};

it("creates an instance, then changes nothing, also when it is stopped", async () => {
  fake.states.push("Pending", "Pending");
  await deploy({ VolumeSizeInGB: 10 });
  expect(callsOf(fake.takeWrites())).toEqual(["CreateNotebookInstance"]);
  await deploy({ VolumeSizeInGB: 10 });
  stop();
  await deploy({ VolumeSizeInGB: 10 });
  expect(fake.takeWrites()).toEqual([]);
});

it("refuses to change a running instance, and says what to do", async () => {
  await deploy();
  fake.takeWrites();
  await expect(deploy({ InstanceType: "ml.t3.large" })).rejects.toThrow(
    /is InService\. Save the work in it, stop it in SageMaker and deploy again/,
  );
  expect(fake.takeWrites()).toEqual([]);
  // The tags of a running instance can change.
  await deploy({ Tags: { team: "shop" } });
  expect(callsOf(fake.takeWrites())).toEqual(["AddTags"]);
});

it("keeps the settings that config leaves out when it updates", async () => {
  await deploy();
  stop();
  live().RootAccess = "Disabled";
  live().VolumeSizeInGB = 30;
  fake.takeWrites();
  await deploy({ InstanceType: "ml.t3.large" });
  const writes = fake.takeWrites();
  expect(callsOf(writes)).toEqual(["UpdateNotebookInstance"]);
  expect(writes[0]![1]).toMatchObject({
    InstanceType: "ml.t3.large",
    RootAccess: "Disabled",
    VolumeSizeInGB: 30,
  });
  expect(live().NotebookInstanceStatus).toBe("Stopped");
});

it("removes the lifecycle config with the option for it", async () => {
  await deploy({ LifecycleConfigName: "setup" });
  stop();
  fake.takeWrites();
  await deploy();
  const writes = fake.takeWrites();
  expect(writes).toHaveLength(1);
  expect(writes[0]![1]).toMatchObject({ DisassociateLifecycleConfig: true });
  expect(writes[0]![1]).not.toHaveProperty("LifecycleConfigName");
  await deploy();
  expect(fake.takeWrites()).toEqual([]);
});

it("refuses a smaller volume, a removed setting and a new subnet", async () => {
  const config = { VolumeSizeInGB: 20, RootAccess: "Disabled" };
  await deploy(config);
  stop();
  fake.takeWrites();
  await expect(deploy({ ...config, VolumeSizeInGB: 10 })).rejects.toThrow(
    /Set VolumeSizeInGB to 20 or more/,
  );
  await expect(deploy({ VolumeSizeInGB: 20 })).rejects.toThrow(
    /Set RootAccess to the value that you want/,
  );
  await expect(deploy({ ...config, SubnetId: "subnet-1" })).rejects.toThrow(
    /can't change SubnetId/,
  );
  live().VolumeSizeInGB = 40;
  await expect(deploy(config)).rejects.toThrow(
    /Set VolumeSizeInGB to 40 or more/,
  );
  expect(fake.takeWrites()).toEqual([]);
});

it("refuses credentials in the URL of a repository", async () => {
  await expect(
    deploy({ DefaultCodeRepository: "https://me:hunter2@example.com/a.git" }),
  ).rejects.toThrow(/DefaultCodeRepository/);
  await expect(
    deploy({ AdditionalCodeRepositories: ["https://example.com/a?token=x"] }),
  ).rejects.toThrow(/AdditionalCodeRepositories/);
  expect(fake.takeWrites()).toEqual([]);
});

it("stops a running instance once, then deletes it", async () => {
  await deploy();
  fake.takeWrites();
  // The first read after the stop still has the old state.
  fake.states.push("InService", "InService", "Stopping");
  fake.states.push("Stopped", "Deleting", "GONE");
  await fake.destroy();
  expect(callsOf(fake.takeWrites())).toEqual([
    "StopNotebookInstance",
    "DeleteNotebookInstance",
  ]);
});
