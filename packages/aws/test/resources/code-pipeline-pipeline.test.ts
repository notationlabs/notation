import { beforeEach, describe, expect, it, vi } from "vitest";
import { ResourceNotFoundError } from "@notation/resource";
import { CodePipelinePipeline } from "src/resources/codepipeline";
import { awsFailure, fails } from "../mock-client";

const mock = await vi.hoisted(async () =>
  (await import("../mock-client")).mockClient(),
);
const { answers, names, inputs } = mock;
vi.mock("src/resources/codepipeline/client", () => ({
  codePipelineClient: () => mock.client,
}));

beforeEach(() => mock.reset());

const none = {} as any;
const key = { Name: "orders" };
const arn = "arn:aws:codepipeline:eu-west-2:123456789012:orders";
const build = {
  name: "Build",
  actionTypeId: {
    category: "Build" as const,
    owner: "AWS" as const,
    provider: "CodeBuild",
    version: "1",
  },
  configuration: { ProjectName: "orders" },
};
const config = {
  Name: "orders",
  RoleArn: "arn:aws:iam::123456789012:role/pipeline",
  ArtifactStore: { type: "S3" as const, location: "acme-artifacts" },
  Stages: [
    {
      name: "Source",
      actions: [
        {
          name: "Source",
          actionTypeId: {
            category: "Source" as const,
            owner: "AWS" as const,
            provider: "S3",
            version: "1",
          },
          configuration: { S3Bucket: "acme", S3ObjectKey: "orders.zip" },
        },
      ],
    },
    { name: "Build", actions: [build] },
  ],
};
const pipeline = new CodePipelinePipeline("orders", { config });
const live = (changes: object = {}) => ({
  name: "orders",
  roleArn: config.RoleArn,
  artifactStore: config.ArtifactStore,
  stages: config.Stages,
  executionMode: "SUPERSEDED",
  pipelineType: "V2",
  version: 3,
  ...changes,
});
const reads = (changes?: object) => {
  answers.getPipeline = () => ({
    pipeline: live(changes),
    metadata: { pipelineArn: arn },
  });
};
const withAction = (changes: object) => [
  config.Stages[0]!,
  { name: "Build", actions: [{ ...build, ...changes }] },
];

it("is untested, so deploy never replaces it", () => {
  expect(pipeline.untested).toBe(true);
  expect(pipeline.requireCreateResult).toBe(true);
});

it("doesn't take over a pipeline that has the name", async () => {
  answers.createPipeline = fails(
    awsFailure("in use", { kind: "already exists" }),
  );
  await expect(pipeline.create(config)).rejects.toThrow(
    /orders already exists.*only if it is yours/,
  );
});

describe("config that could hold a secret", () => {
  it.each([
    ["OAuthToken", { configuration: { OAuthToken: "s3cret" } }],
    [
      "EnvironmentVariables",
      { configuration: { ProjectName: "a", EnvironmentVariables: "s3cret" } },
    ],
    ["an unknown setting", { configuration: { Custom: "s3cret" } }],
    [
      "the input of Step Functions",
      { configuration: { InputType: "Literal", Input: "s3cret" } },
    ],
    [
      "a plain-text variable",
      {
        environmentVariables: [
          { name: "TOKEN", type: "PLAINTEXT", value: "s3cret" },
        ],
      },
    ],
  ])("refuses %s", (_, changes) => {
    let message = "";
    try {
      new CodePipelinePipeline("bad", {
        config: { ...config, Stages: withAction(changes) } as any,
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/plain text/);
    expect(message).not.toContain("s3cret");
  });

  it("refuses the default value of a variable", () => {
    expect(
      () =>
        new CodePipelinePipeline("bad", {
          config: {
            ...config,
            Variables: [{ name: "token", defaultValue: "s3cret" }],
          } as any,
        }),
    ).toThrow(/plain text/);
  });
});

describe("read", () => {
  it("shows no difference from what CodePipeline fills in", async () => {
    reads({
      stages: withAction({ runOrder: 1, region: "eu-west-2" }),
      triggers: [{ providerType: "CodeStarSourceConnection" }],
    });
    await expect(pipeline.read!(key, undefined, config)).resolves.toEqual({
      ...key,
      PipelineArn: arn,
      RoleArn: config.RoleArn,
      ArtifactStore: config.ArtifactStore,
      Stages: config.Stages,
      ExecutionMode: "SUPERSEDED",
      Variables: [],
      Tags: {},
    });
  });

  it("shows an action that someone added, without its settings", async () => {
    const token = {
      ...build,
      name: "Extra",
      configuration: { OAuthToken: "s3cret" },
    };
    reads({
      stages: [config.Stages[0], { name: "Build", actions: [build, token] }],
      variables: [{ name: "token", defaultValue: "s3cret" }],
    });
    const found: any = await pipeline.read!(key, undefined, config);
    expect(found.Stages[1].actions).toHaveLength(2);
    expect(found.Variables).toEqual([
      { name: "token", defaultValue: "[hidden]" },
    ]);
    expect(JSON.stringify(found)).not.toContain("s3cret");
  });

  it("hides a plain-text variable that replaced a declared one", async () => {
    const environmentVariables = [
      { name: "TOKEN", type: "SECRETS_MANAGER" as const, value: "orders" },
    ];
    reads({
      stages: withAction({
        environmentVariables: [{ name: "TOKEN", value: "s3cret" }],
      }),
    });
    const params = { ...config, Stages: withAction({ environmentVariables }) };
    const found = await pipeline.read!(key, undefined, params as any);
    expect(JSON.stringify(found)).toContain("[hidden]");
    expect(JSON.stringify(found)).not.toContain("s3cret");
  });

  it("reports a missing pipeline", async () => {
    answers.getPipeline = fails(awsFailure("gone", { kind: "not found" }));
    await expect(pipeline.read!(key)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });
});

describe("update", () => {
  it("keeps the type and the triggers that the config doesn't set", async () => {
    const triggers = [{ providerType: "CodeStarSourceConnection" }];
    reads({ triggers });
    const params = { ...config, ExecutionMode: "QUEUED" as const };
    await pipeline.update!(
      key,
      { ExecutionMode: "QUEUED" } as any,
      params,
      none,
    );
    expect(inputs("updatePipeline")).toEqual([
      {
        pipeline: {
          name: "orders",
          roleArn: config.RoleArn,
          artifactStore: config.ArtifactStore,
          stages: config.Stages,
          executionMode: "QUEUED",
          pipelineType: "V2",
          triggers,
        },
      },
    ]);
  });

  it("keeps the key that someone else has added to the artifact store", async () => {
    const encryptionKey = { id: "alias/theirs", type: "KMS" };
    reads({ artifactStore: { ...config.ArtifactStore, encryptionKey } });
    const params = { ...config, ExecutionMode: "QUEUED" as const };
    const patch = { ExecutionMode: "QUEUED" } as any;
    await pipeline.update!(key, patch, params, none);
    expect(inputs("updatePipeline")[0].pipeline.artifactStore).toEqual({
      ...config.ArtifactStore,
      encryptionKey,
    });
  });

  it("removes triggers that were removed from the config", async () => {
    reads({ triggers: [{ providerType: "CodeStarSourceConnection" }] });
    await pipeline.update!(key, { Triggers: undefined } as any, config, none);
    expect(inputs("updatePipeline")[0].pipeline).not.toHaveProperty("triggers");
  });

  it("changes the tags without cancelling executions", async () => {
    reads();
    answers.listTagsForResource = () => ({ tags: [{ key: "old", value: "" }] });
    const Tags = { team: "web" };
    await pipeline.update!(key, { Tags } as any, { ...config, Tags }, none);
    expect(names()).toEqual([
      "getPipeline",
      "listTagsForResource",
      "untagResource",
      "tagResource",
    ]);
  });
});
