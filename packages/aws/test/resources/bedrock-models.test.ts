import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BedrockCustomModelDeployment,
  BedrockImportedModel,
  BedrockProvisionedModelThroughput,
} from "src/resources/bedrock";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const account = "arn:aws:bedrock:eu-west-1:123456789012";
const model = (id: string) =>
  `${account}:custom-model/amazon.nova-lite-v1:0/${id.padEnd(12, "0")}`;
const baseModel = "amazon.nova-lite-v1:0";
const baseArn = `arn:aws:bedrock:eu-west-1::foundation-model/${baseModel}`;

let throughput: Record<string, any> | undefined;
let deployment: Record<string, any> | undefined;
let jobs: Record<string, any>[];
let imported: Record<string, any> | undefined;
let tags: Record<string, string>;
let failures: Record<string, Error[]>;
/** Changes that the next reads of a resource show, before its own state. */
let reads: Record<string, any>[];
/** Changes the resource at the end of an update. */
let afterUpdate: (live: Record<string, any>) => void;
let fake: ReturnType<typeof fakeDeploys>;
let clock = 0;

const now = () => new Date(Date.UTC(2030, 0, 1) + ++clock * 1_000);
const fail = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const missing = () => awsError("ResourceNotFoundException", "Not found", 404);
const live = (target: Record<string, any> | undefined) => {
  if (!target) throw missing();
  return { ...target, ...reads.shift() };
};
const setTags = (list?: { key: string; value: string }[]) => {
  tags = Object.fromEntries((list ?? []).map(({ key, value }) => [key, value]));
};

beforeEach(() => {
  throughput = undefined;
  deployment = undefined;
  jobs = [];
  imported = undefined;
  tags = {};
  failures = {};
  reads = [];
  afterUpdate = () => {};
  fake = fakeDeploys(
    sdkClient("bedrock", "BedrockClient"),
    [
      BedrockCustomModelDeployment,
      BedrockImportedModel,
      BedrockProvisionedModelThroughput,
    ],
    {
      ListProvisionedModelThroughputs: () => ({
        provisionedModelSummaries: throughput ? [throughput] : [],
      }),
      CreateProvisionedModelThroughput(input) {
        const modelArn = input.modelId.startsWith("arn:")
          ? input.modelId
          : baseArn;
        throughput = {
          provisionedModelName: input.provisionedModelName,
          modelArn,
          desiredModelArn: modelArn,
          status: "InService",
          commitmentDuration: input.commitmentDuration,
          commitmentExpirationTime: input.commitmentDuration && now(),
          lastModifiedTime: now(),
        };
        setTags(input.tags);
        fail("CreateProvisionedModelThroughput");
        return { provisionedModelArn: `${account}:provisioned-model/p1` };
      },
      GetProvisionedModelThroughput() {
        fail("GetProvisionedModelThroughput");
        return live(throughput);
      },
      UpdateProvisionedModelThroughput(input) {
        fail("UpdateProvisionedModelThroughput");
        throughput!.status = "InService";
        throughput!.lastModifiedTime = now();
        throughput!.provisionedModelName = input.desiredProvisionedModelName;
        if (input.desiredModelId) throughput!.modelArn = input.desiredModelId;
        afterUpdate(throughput!);
      },
      DeleteProvisionedModelThroughput() {
        fail("DeleteProvisionedModelThroughput");
        throughput = undefined;
      },
      ListCustomModelDeployments: () => ({
        modelDeploymentSummaries: deployment
          ? [{ customModelDeploymentName: deployment.modelDeploymentName }]
          : [],
      }),
      CreateCustomModelDeployment({ tags: list, ...input }) {
        deployment = { ...input, status: "Active", lastUpdatedAt: now() };
        setTags(list);
        fail("CreateCustomModelDeployment");
        return {
          customModelDeploymentArn: `${account}:custom-model-deployment/d1`,
        };
      },
      GetCustomModelDeployment() {
        fail("GetCustomModelDeployment");
        return live(deployment);
      },
      UpdateCustomModelDeployment({ modelArn }) {
        Object.assign(deployment!, {
          modelArn,
          status: "Active",
          lastUpdatedAt: now(),
          updateDetails: { modelArn, updateStatus: "UpdateCompleted" },
        });
        afterUpdate(deployment!);
      },
      DeleteCustomModelDeployment() {
        fail("DeleteCustomModelDeployment");
        deployment = undefined;
      },
      ListImportedModels: () => ({
        modelSummaries: imported ? [imported] : [],
      }),
      ListModelImportJobs: () => ({
        modelImportJobSummaries: jobs.filter(
          ({ status }) => status === "InProgress",
        ),
      }),
      CreateModelImportJob({ importedModelTags, ...input }) {
        fail("CreateModelImportJob");
        const jobArn = `${account}:model-import-job/${jobs.length + 1}`;
        const importedModelArn = `${account}:imported-model/${jobs.length + 1}`;
        jobs.push({ ...input, jobArn, importedModelArn, status: "Completed" });
        imported = {
          modelArn: importedModelArn,
          modelName: input.importedModelName,
          jobArn,
        };
        setTags(importedModelTags);
        fail("AfterModelImportJob");
        return { jobArn };
      },
      GetModelImportJob({ jobIdentifier }) {
        fail("GetModelImportJob");
        return live(jobs.find(({ jobArn }) => jobArn === jobIdentifier));
      },
      GetImportedModel({ modelIdentifier }) {
        fail("GetImportedModel");
        if (
          modelIdentifier !== imported?.modelArn &&
          modelIdentifier !== imported?.modelName
        ) {
          throw missing();
        }
        return imported;
      },
      DeleteImportedModel({ modelIdentifier }) {
        expect(modelIdentifier).toBe(imported!.modelArn);
        imported = undefined;
      },
      ListTagsForResource: () => ({
        tags: Object.entries(tags).map(([key, value]) => ({ key, value })),
      }),
      TagResource({ tags: list }) {
        for (const { key, value } of list) tags[key] = value;
      },
      UntagResource({ tagKeys }) {
        for (const key of tagKeys) delete tags[key];
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);
const lost = () => awsError("InternalServerException", "Try again", 500);

describe("BedrockProvisionedModelThroughput", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof BedrockProvisionedModelThroughput>[1]
  >["config"];
  const custom = {
    ProvisionedModelName: "shop-answers",
    ModelId: model("a"),
    ModelUnits: 1,
    CommitmentDuration: "NoCommitment",
    Tags: { team: "shop" },
  } satisfies Config;
  const foundation = { ...custom, ModelId: baseModel } satisfies Config;
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new BedrockProvisionedModelThroughput("answers", { config });
    });

  it("needs a choice about the commitment", async () => {
    const { CommitmentDuration: _, ...rest } = custom;
    await expect(deploy(rest as unknown as Config)).rejects.toThrow(
      "CommitmentDuration",
    );
    expect(calls()).toEqual([]);
  });

  it.each([
    ["NoCommitment", undefined],
    ["OneMonth", "OneMonth"],
  ] as const)("buys once with %s", async (CommitmentDuration, sent) => {
    reads = [{ status: "Creating" }, { status: "Creating" }];
    await deploy({ ...foundation, CommitmentDuration });
    const [[call, input], ...rest] = fake.takeWrites();
    expect(call).toBe("CreateProvisionedModelThroughput");
    expect(input!.commitmentDuration).toBe(sent);
    expect(rest).toEqual([]);
    await deploy({ ...foundation, CommitmentDuration });
    expect(calls()).toEqual([]);
  });

  it("waits for a purchase that isn't visible yet", async () => {
    failures.GetProvisionedModelThroughput = [missing(), missing()];
    await deploy(custom);
    await deploy(custom);
    expect(calls()).toEqual(["CreateProvisionedModelThroughput"]);
  });

  it("doesn't buy again after a lost answer", async () => {
    failures.CreateProvisionedModelThroughput = [lost()];
    await expect(deploy(custom)).rejects.toThrow("Try again");
    expect(calls()).toHaveLength(1);
    await expect(deploy(custom)).rejects.toThrow("Refusing to take over");
    expect(calls()).toEqual([]);
  });

  it.each([{ ModelUnits: 2 }, { CommitmentDuration: "SixMonths" }] as const)(
    "refuses to buy a replacement for %j",
    async (change) => {
      await deploy(custom);
      calls();
      await expect(deploy({ ...custom, ...change })).rejects.toThrow(
        "would buy another one",
      );
      expect(calls()).toEqual([]);
    },
  );

  it("changes the model and the name of a custom model's throughput", async () => {
    await deploy(custom);
    fake.takeWrites();
    // The read before the update, and a stale one after it.
    reads = [{}, { ...throughput }, { status: "Updating" }];
    await deploy({
      ...custom,
      ModelId: model("b"),
      ProvisionedModelName: "shop-replies",
    });
    expect(reads).toEqual([]);
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateProvisionedModelThroughput",
        expect.objectContaining({
          desiredModelId: model("b"),
          desiredProvisionedModelName: "shop-replies",
        }),
      ],
    ]);
  });

  it("renames that of a foundation model, without sending a model", async () => {
    await deploy(foundation);
    fake.takeWrites();
    await deploy({ ...foundation, ProvisionedModelName: "shop-replies" });
    const [[, input]] = fake.takeWrites() as [[string, any]];
    expect(input.desiredModelId).toBeUndefined();
    await expect(
      deploy({ ...foundation, ModelId: model("b") }),
    ).rejects.toThrow("Bedrock can't change ModelId");
    expect(calls()).toEqual([]);
  });

  it("says why an update failed, and repeats it in the next deploy", async () => {
    await deploy(custom);
    afterUpdate = (target) =>
      Object.assign(target, {
        modelArn: model("a"),
        status: "Failed",
        failureMessage: "No capacity.",
      });
    const changed = { ...custom, ModelId: model("b") };
    await expect(deploy(changed)).rejects.toThrow("No capacity.");
    calls();
    afterUpdate = () => {};
    await deploy(changed);
    expect(calls()).toEqual(["UpdateProvisionedModelThroughput"]);
    expect(throughput!.modelArn).toBe(model("b"));
  });

  it("keeps one until its commitment ends", async () => {
    const committed = { ...custom, CommitmentDuration: "OneMonth" } as const;
    await deploy(committed);
    calls();
    await expect(fake.destroy()).rejects.toThrow("You committed to pay");
    expect(calls()).toEqual([]);
    await deploy(committed);
    expect(calls()).toEqual([]);
    throughput!.commitmentExpirationTime = new Date(0);
    await fake.destroy();
    expect(calls()).toEqual(["DeleteProvisionedModelThroughput"]);
  });
});

describe("BedrockCustomModelDeployment", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof BedrockCustomModelDeployment>[1]
  >["config"];
  const config = {
    ModelDeploymentName: "shop-answers",
    ModelArn: model("a"),
    Description: "Answers of the shop",
    Tags: { team: "shop" },
  } satisfies Config;
  const deploy = (change: Partial<Config> = {}) =>
    fake.deploy(() => {
      new BedrockCustomModelDeployment("answers", {
        config: { ...config, ...change },
      });
    });

  // AWS documents both spellings.
  it.each(["Creating", "CREATING"])("waits while it is %s", async (status) => {
    reads = [{ status }, { status }];
    await deploy();
    await deploy();
    expect(calls()).toEqual(["CreateCustomModelDeployment"]);
  });

  it("waits for a deployment that isn't visible yet", async () => {
    failures.GetCustomModelDeployment = [missing(), missing()];
    await deploy();
    await deploy();
    expect(calls()).toEqual(["CreateCustomModelDeployment"]);
  });

  it("doesn't make a second one after a lost answer", async () => {
    failures.CreateCustomModelDeployment = [lost()];
    await expect(deploy()).rejects.toThrow("Try again");
    calls();
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    expect(calls()).toEqual([]);
  });

  it("waits for the new model, and not for an earlier update", async () => {
    await deploy();
    await deploy({ ModelArn: model("b") });
    calls();
    // The read before the update, and a stale one after it.
    reads = [
      {},
      { ...deployment },
      { updateDetails: { modelArn: model("c"), updateStatus: "Updating" } },
    ];
    await deploy({ ModelArn: model("c"), Tags: {} });
    expect(reads).toEqual([]);
    expect(calls()).toEqual(["UpdateCustomModelDeployment", "UntagResource"]);
  });

  it("repeats an update that failed, also if Bedrock reports the new model", async () => {
    await deploy();
    afterUpdate = (target) => {
      target.updateDetails.updateStatus = "UpdateFailed";
      target.failureMessage = "The model can't be deployed.";
    };
    const ModelArn = model("b");
    await expect(deploy({ ModelArn })).rejects.toThrow("can't be deployed");
    calls();
    afterUpdate = () => {};
    await deploy({ ModelArn });
    expect(calls()).toEqual(["UpdateCustomModelDeployment"]);
    await deploy({ ModelArn });
    expect(calls()).toEqual([]);
  });

  it("restores the model that someone changed", async () => {
    await deploy();
    calls();
    deployment!.modelArn = model("x");
    await deploy();
    expect(calls()).toEqual(["UpdateCustomModelDeployment"]);
    expect(deployment!.modelArn).toBe(model("a"));
  });

  it.each([{ ModelDeploymentName: "other" }, { Description: "Other" }])(
    "refuses a change that needs a new ARN: %j",
    async (change) => {
      await deploy();
      calls();
      await expect(deploy(change)).rejects.toThrow("would have another ARN");
      expect(calls()).toEqual([]);
    },
  );

  it("keeps one that Bedrock refuses to delete", async () => {
    await deploy();
    failures.DeleteCustomModelDeployment = [
      awsError("ConflictException", "It is in use."),
    ];
    await expect(fake.destroy()).rejects.toThrow("It is in use.");
    await fake.destroy();
    expect(deployment).toBeUndefined();
  });
});

describe("BedrockImportedModel", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof BedrockImportedModel>[1]
  >["config"];
  const config = {
    ImportedModelName: "shop_answers",
    RoleArn: "arn:aws:iam::123456789012:role/import",
    ModelDataSource: { s3DataSource: { s3Uri: "s3://shop-models/answers/" } },
    Tags: { team: "shop" },
  } satisfies Config;
  const deploy = (change: Partial<Config> = {}) =>
    fake.deploy(() => {
      new BedrockImportedModel("answers", { config: { ...config, ...change } });
    });
  const running = { status: "InProgress" };
  /** A deploy that stops while the import runs. */
  async function interruptedDeploy() {
    failures.GetModelImportJob = [awsError("AccessDeniedException", "Expired")];
    await expect(deploy()).rejects.toThrow("Expired");
  }

  it("imports once, and then changes only tags", async () => {
    reads = [running, running];
    await deploy();
    const [[call, input]] = fake.takeWrites() as [[string, any]];
    expect(call).toBe("CreateModelImportJob");
    expect(input.jobName).toMatch(/^shop-answers-[a-z0-9]+$/);
    await deploy();
    expect(calls()).toEqual([]);
    await deploy({ Tags: { owner: "me" } });
    expect(calls()).toEqual(["UntagResource", "TagResource"]);
    expect(tags).toEqual({ owner: "me" });
  });

  it("continues to wait for the same job in the next deploy", async () => {
    await interruptedDeploy();
    await deploy();
    expect(calls()).toEqual(["CreateModelImportJob"]);
  });

  it("says why an import failed, and imports again in the next deploy", async () => {
    const failed = { status: "Failed", failureMessage: "No weights found." };
    reads = [running, failed];
    await expect(deploy()).rejects.toThrow("No weights found.");
    Object.assign(jobs[0]!, failed);
    imported = undefined;
    await deploy();
    expect(calls()).toEqual(["CreateModelImportJob", "CreateModelImportJob"]);
  });

  it("waits for a model that isn't visible yet", async () => {
    reads = [running];
    failures.GetImportedModel = [missing()];
    await deploy();
    expect(calls()).toEqual(["CreateModelImportJob"]);
  });

  it("finds the model when the job is gone, but not one of another job", async () => {
    await deploy();
    jobs = [];
    await deploy();
    expect(calls()).toEqual(["CreateModelImportJob"]);
    imported!.jobArn = "another";
    await fake.destroy();
    expect(imported).toBeDefined();
    expect(calls()).toEqual([]);
  });

  it("doesn't import again after a lost answer", async () => {
    failures.AfterModelImportJob = [lost()];
    await expect(deploy()).rejects.toThrow("Try again");
    calls();
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    const model = imported;
    imported = undefined;
    jobs[0]!.status = "InProgress";
    await expect(deploy()).rejects.toThrow("already importing");
    expect(calls()).toEqual([]);
    expect(model).toBeDefined();
  });

  it("waits for the import of another model", async () => {
    jobs = [{ importedModelName: "other", status: "InProgress" }];
    failures.CreateModelImportJob = [
      awsError("ServiceQuotaExceededException", "One job at a time"),
    ];
    await deploy();
    expect(calls()).toEqual(["CreateModelImportJob", "CreateModelImportJob"]);
  });

  it("refuses a change that needs another import", async () => {
    await deploy();
    calls();
    await expect(
      deploy({
        ModelDataSource: { s3DataSource: { s3Uri: "s3://shop-models/v2/" } },
      }),
    ).rejects.toThrow("another import would delete this model");
    expect(calls()).toEqual([]);
  });

  it("waits for a running import before it deletes the model", async () => {
    await interruptedDeploy();
    calls();
    reads = [running, running];
    await fake.destroy();
    expect(calls()).toEqual(["DeleteImportedModel"]);
    expect(imported).toBeUndefined();
  });

  it("deletes a model that isn't visible right after the import", async () => {
    await interruptedDeploy();
    calls();
    reads = [running];
    failures.GetImportedModel = [missing(), missing()];
    await fake.destroy();
    expect(calls()).toEqual(["DeleteImportedModel"]);
    expect(imported).toBeUndefined();
  });

  it("stops looking for a model that someone deleted", async () => {
    await interruptedDeploy();
    calls();
    imported = undefined;
    reads = [running];
    await fake.destroy();
    expect(calls()).toEqual([]);
  });
});
