import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
  type BaseResource,
} from "@notation/resource";
import { CodeBuildProject } from "src/resources/codebuild";
import { awsFailure, fails } from "../mock-client";

const mock = await vi.hoisted(async () =>
  (await import("../mock-client")).mockClient(),
);
const { answers, names, inputs } = mock;
vi.mock("src/resources/codebuild/client", () => ({
  codeBuildClient: () => mock.client,
}));

beforeEach(() => mock.reset());

const none = {} as any;
const key = { Name: "orders" };
const arn = "arn:aws:codebuild:eu-west-2:123456789012:project/orders";
const config = {
  Name: "orders",
  ServiceRole: "arn:aws:iam::123456789012:role/build",
  Source: {
    type: "GITHUB" as const,
    location: "https://github.com/acme/orders.git",
  },
  Artifacts: { type: "NO_ARTIFACTS" as const },
  Environment: {
    type: "LINUX_CONTAINER" as const,
    image: "aws/codebuild/standard:7.0",
    computeType: "BUILD_GENERAL1_SMALL" as const,
  },
};
const project = new CodeBuildProject("orders", { config });

// What CodeBuild returns for a project with only the required settings.
const live = (changes: Record<string, any> = {}) => ({
  name: "orders",
  arn,
  serviceRole: config.ServiceRole,
  source: { ...config.Source, insecureSsl: false, reportBuildStatus: false },
  artifacts: config.Artifacts,
  cache: { type: "NO_CACHE" },
  timeoutInMinutes: 60,
  queuedTimeoutInMinutes: 480,
  encryptionKey: "arn:aws:kms:eu-west-2:123456789012:alias/aws/s3",
  tags: [],
  badge: { badgeEnabled: false },
  projectVisibility: "PRIVATE",
  ...changes,
  environment: {
    ...config.Environment,
    environmentVariables: [],
    privilegedMode: false,
    imagePullCredentialsType: "CODEBUILD",
    ...changes.environment,
  },
});
const reads = (changes?: Record<string, any>) => {
  answers.batchGetProjects = () => ({ projects: [live(changes)] });
};
const read = (params: any = config) => project.read!(key, undefined, params);
const roleError = awsFailure(
  "CodeBuild is not authorized to perform: sts:AssumeRole on service role.",
  { code: "InvalidInputException", kind: "invalid input" },
);

describe("create", () => {
  it("waits for a new role", async () => {
    answers.createProject = fails(roleError);
    const error = await project.create(config).catch((caught) => caught);
    expect(ResourceOperationPendingError.is(error)).toBe(true);
    expect(error.advice).toMatch(/codebuild.amazonaws.com/);
  });

  it("doesn't take over a project that has the name", async () => {
    answers.createProject = fails(
      awsFailure("Project already exists", { kind: "already exists" }),
    );
    await expect(project.create(config)).rejects.toThrow(
      /orders already exists.*only if it is yours/,
    );
    expect(project.requireCreateResult).toBe(true);
  });

  it("reports an unknown outcome when the answer is lost", async () => {
    answers.createProject = fails(awsFailure("oops", { status: 503 }));
    await expect(project.create(config)).rejects.toSatisfy(
      ResourceCreationUnknownError.is,
    );
  });

  describe("of a public project", () => {
    const params = { ...config, ProjectVisibility: "PUBLIC_READ" as const };
    beforeEach(() => {
      answers.createProject = () => ({ project: { arn } });
    });

    it("publishes the same project after a wait", async () => {
      answers.updateProjectVisibility = fails(
        awsFailure("busy", { status: 500 }),
      );
      const error = await project.create(params).catch((caught) => caught);
      expect(ResourceOperationPendingError.is(error)).toBe(true);
      delete answers.updateProjectVisibility;
      await project.create(params, error.callbackContext);
      expect(inputs("createProject")).toHaveLength(1);
      expect(inputs("updateProjectVisibility")).toHaveLength(2);
    });

    it("deletes the new project when CodeBuild refuses", async () => {
      answers.updateProjectVisibility = fails(awsFailure("denied"));
      await expect(project.create(params)).rejects.toThrow("denied");
      expect(names().at(-1)).toBe("deleteProject");
    });
  });
});

describe("read", () => {
  it("shows no difference from CodeBuild's defaults", async () => {
    reads({ buildBatchConfig: {} });
    const found = (await read()) as Record<string, unknown>;
    for (const name of ["Source", "Artifacts", "Environment"] as const) {
      expect(found[name]).toEqual(config[name]);
    }
    for (const [name, item] of Object.entries(project.schema)) {
      if (item.propertyType !== "param" || item.default === undefined) continue;
      expect([name, found[name]]).toEqual([name, item.default]);
    }
  });

  it("shows a changed setting that the config leaves out", async () => {
    reads({
      environment: { privilegedMode: true },
      logsConfig: { cloudWatchLogs: { status: "DISABLED" } },
      concurrentBuildLimit: 3,
      projectVisibility: "PUBLIC_READ",
    });
    await expect(read()).resolves.toMatchObject({
      Environment: { privilegedMode: true },
      LogsConfig: { cloudWatchLogs: { status: "DISABLED" } },
      ConcurrentBuildLimit: 3,
      ProjectVisibility: "PUBLIC_READ",
    });
  });

  it("keeps the order of the config for lists without an order", async () => {
    const VpcConfig = {
      vpcId: "vpc-1",
      subnets: ["subnet-2", "subnet-1"],
      securityGroupIds: ["sg-1"],
    };
    reads({ vpcConfig: { ...VpcConfig, subnets: ["subnet-1", "subnet-2"] } });
    await expect(read({ ...config, VpcConfig })).resolves.toMatchObject({
      VpcConfig,
    });
  });

  it("never returns a secret that someone added outside Notation", async () => {
    reads({
      source: {
        type: "GITHUB",
        location: "https://user:s3cret@github.com/acme/orders.git",
        buildspec: "version: 0.2\nenv:\n  variables:\n    TOKEN: s3cret",
        auth: { type: "OAUTH", resource: "s3cret" },
      },
      environment: {
        environmentVariables: [
          { name: "TOKEN", value: "s3cret", type: "PLAINTEXT" },
          { name: "OLD", value: "s3cret" },
          { name: "REF", value: "/orders/token", type: "PARAMETER_STORE" },
        ],
      },
      webhook: { secret: "s3cret" },
    });
    const found = await read();
    expect(JSON.stringify(found)).not.toContain("s3cret");
    expect(found).toMatchObject({
      Source: { buildspec: "[inline buildspec]" },
      Environment: {
        environmentVariables: [
          { name: "TOKEN", type: "PLAINTEXT", value: "[hidden]" },
          { name: "OLD", type: "PLAINTEXT", value: "[hidden]" },
          { name: "REF", type: "PARAMETER_STORE", value: "/orders/token" },
        ],
      },
    });
  });
});

describe("config that could hold a secret", () => {
  const Source = config.Source;
  it.each([
    [
      "a plain-text variable",
      {
        Environment: {
          ...config.Environment,
          environmentVariables: [
            { name: "TOKEN", type: "PLAINTEXT", value: "s3cret" },
          ],
        },
      },
    ],
    [
      "an inline buildspec",
      { Source: { ...Source, buildspec: "version: 0.2 # s3cret" } },
    ],
    [
      "a token in a URL",
      { Source: { ...Source, location: "https://s3cret@github.com/a/b.git" } },
    ],
  ])("refuses %s", (_, changes) => {
    let message = "";
    try {
      new CodeBuildProject("bad", { config: { ...config, ...changes } as any });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/plain text/);
    expect(message).not.toContain("s3cret");
  });

  it.each(["ci/buildspec.yml", "arn:aws:s3:::acme-builds/orders.yml"])(
    "accepts the buildspec %s",
    (buildspec) => {
      expect(
        () =>
          new CodeBuildProject("good", {
            config: { ...config, Source: { ...Source, buildspec } },
          }),
      ).not.toThrow();
    },
  );
});

describe("update", () => {
  const update = (patch: any, params: any = config) =>
    project.update!(key, patch, params, none);

  it("only sends what changed, and clears what was removed", async () => {
    await update({
      Description: undefined,
      VpcConfig: null,
      ConcurrentBuildLimit: null,
      BuildBatchConfig: null,
      EncryptionKey: "alias/aws/s3",
      Tags: {},
    });
    expect(inputs("updateProject")).toEqual([
      {
        name: "orders",
        description: "",
        vpcConfig: {},
        concurrentBuildLimit: -1,
        buildBatchConfig: {},
        encryptionKey: "alias/aws/s3",
        tags: [],
      },
    ]);
    expect(names()).not.toContain("updateProjectVisibility");
  });

  it("makes a project private with a call of its own", async () => {
    reads();
    await update({ ProjectVisibility: "PRIVATE", ResourceAccessRole: null });
    expect(names()).not.toContain("updateProject");
    expect(inputs("updateProjectVisibility")).toEqual([
      { projectArn: arn, projectVisibility: "PRIVATE" },
    ]);
  });
});

it("refuses a replacement, which would remove the webhook", () => {
  expect(
    (project as BaseResource).rejectChange!(config, config, {
      replace: true,
    } as any),
  ).toMatch(/webhook/);
});
