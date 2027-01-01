import { createRequire } from "node:module";
import { STSClient } from "@aws-sdk/client-sts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import {
  ECRLifecyclePolicy,
  ECRRepository,
  ECRRepositoryPolicy,
} from "src/resources/ecr";

// These tests run whole deploys, because the engine decides what an
// interrupted create owns. The fake replaces the `send` of the SDK's client,
// so that the errors are matched as those of ECR are.
const require = createRequire(import.meta.url);
const { ECRClient } = createRequire(
  require.resolve("@notation/blueprints-aws-ecr"),
)("@aws-sdk/client-ecr");

const name = "shop/api";
const scope = { app: "shop", stage: "dev" };
const arnOf = (repository: string) =>
  `arn:aws:ecr:us-west-2:123456789012:repository/${repository}`;

type Tag = { Key: string; Value: string };
type FakeRepository = {
  images: number;
  settings: Record<string, unknown>;
  tags: Tag[];
  lifecycle?: string;
  policy?: string;
};

let repositories: Map<string, FakeRepository>;
let writes: [call: string, input: Record<string, unknown>][];
let runtime: NodeDurableRuntime;
let executions: number;

const newRepository = (): FakeRepository => ({
  images: 0,
  settings: {},
  tags: [],
});

const refusal = (code: string) =>
  Object.assign(new Error(code), {
    name: code,
    $metadata: { httpStatusCode: 400 },
  });

const find = (repositoryName: string) => {
  const found = repositories.get(repositoryName);
  if (!found) throw refusal("RepositoryNotFoundException");
  return found;
};
const byArn = (arn: string) => find(arn.slice(arnOf("").length));

const answers: Record<string, (input: any) => unknown> = {
  CreateRepository({ repositoryName, tags = [], ...settings }) {
    if (repositories.has(repositoryName)) {
      throw refusal("RepositoryAlreadyExistsException");
    }
    repositories.set(repositoryName, { images: 0, settings, tags });
  },
  DescribeRepositories({ repositoryNames: [repositoryName] }) {
    return {
      repositories: [
        {
          ...find(repositoryName).settings,
          repositoryName,
          repositoryArn: arnOf(repositoryName),
          repositoryUri: `123456789012.dkr.ecr.us-west-2.amazonaws.com/${repositoryName}`,
        },
      ],
    };
  },
  ListTagsForResource: ({ resourceArn }) => ({ tags: byArn(resourceArn).tags }),
  PutImageTagMutability({ repositoryName, ...settings }) {
    const found = find(repositoryName);
    found.settings = {
      ...found.settings,
      imageTagMutabilityExclusionFilters: undefined,
      ...settings,
    };
  },
  PutImageScanningConfiguration({ repositoryName, ...settings }) {
    Object.assign(find(repositoryName).settings, settings);
  },
  TagResource({ resourceArn, tags }) {
    byArn(resourceArn).tags.push(...tags);
  },
  UntagResource({ resourceArn, tagKeys }) {
    const found = byArn(resourceArn);
    found.tags = found.tags.filter(({ Key }) => !tagKeys.includes(Key));
  },
  DeleteRepository({ repositoryName }) {
    if (find(repositoryName).images > 0) {
      throw refusal("RepositoryNotEmptyException");
    }
    repositories.delete(repositoryName);
  },
  GetLifecyclePolicy({ repositoryName }) {
    const lifecyclePolicyText = find(repositoryName).lifecycle;
    if (!lifecyclePolicyText) throw refusal("LifecyclePolicyNotFoundException");
    return { lifecyclePolicyText };
  },
  PutLifecyclePolicy({ repositoryName, lifecyclePolicyText }) {
    find(repositoryName).lifecycle = lifecyclePolicyText;
  },
  DeleteLifecyclePolicy({ repositoryName }) {
    find(repositoryName).lifecycle = undefined;
  },
  GetRepositoryPolicy({ repositoryName }) {
    const policyText = find(repositoryName).policy;
    if (!policyText) throw refusal("RepositoryPolicyNotFoundException");
    return { policyText };
  },
  SetRepositoryPolicy({ repositoryName, policyText }) {
    find(repositoryName).policy = policyText;
  },
  DeleteRepositoryPolicy({ repositoryName }) {
    find(repositoryName).policy = undefined;
  },
};

beforeEach(() => {
  vi.stubEnv("AWS_PROFILE", undefined);
  vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
  // Deploy checks the account with the built package, which shares this client.
  vi.spyOn(STSClient.prototype, "send").mockImplementation(async () => ({
    Account: "123456789012",
    Arn: "arn:aws:iam::123456789012:user/test",
  }));
  repositories = new Map();
  writes = [];
  executions = 0;
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  vi.spyOn(ECRClient.prototype, "send").mockImplementation((async (
    command: any,
  ) => {
    const call = command.constructor.name.replace(/Command$/, "");
    if (!/^(Get|List|Describe)/.test(call)) writes.push([call, command.input]);
    return structuredClone(answers[call]!(command.input) ?? {});
  }) as any);
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(workflowId: "deploy" | "destroy", declare: () => void) {
  const { resources } = await collectResourceGraph(declare, { scope });
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([
      ECRLifecyclePolicy,
      ECRRepository,
      ECRRepositoryPolicy,
    ]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({
        ...options,
        workflowId,
        params: { approval: "all" },
      }));
}

const destroy = () => run("destroy", () => {});
const calls = () => writes.map(([call]) => call);

describe("ECRRepository", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof ECRRepository>[1]
  >["config"];
  const deploy = (config: Partial<Config> = {}) =>
    run("deploy", () => {
      new ECRRepository("api", { config: { RepositoryName: name, ...config } });
    });

  it("makes only the calls that a change needs", async () => {
    const filters = [{ filterType: "WILDCARD" as const, filter: "latest" }];
    await deploy({
      ImageTagMutability: "IMMUTABLE_WITH_EXCLUSION",
      ImageTagMutabilityExclusionFilters: filters,
      ImageScanningConfiguration: { scanOnPush: true },
      Tags: { team: "shop", stage: "dev" },
    });
    writes = [];

    // What config no longer sets gets the value of a new repository.
    await deploy({ Tags: { team: "web" } });
    const resourceArn = arnOf(name);
    expect(writes).toEqual([
      [
        "PutImageTagMutability",
        { repositoryName: name, imageTagMutability: "MUTABLE" },
      ],
      [
        "PutImageScanningConfiguration",
        {
          repositoryName: name,
          imageScanningConfiguration: { scanOnPush: false },
        },
      ],
      ["UntagResource", { resourceArn, tagKeys: ["stage"] }],
      ["TagResource", { resourceArn, tags: [{ Key: "team", Value: "web" }] }],
    ]);
    writes = [];
    await deploy({ Tags: { team: "web" } });
    expect(writes).toEqual([]);
  });

  it("leaves the scan setting alone unless config sets it", async () => {
    await deploy();
    const scan = { scanOnPush: true };
    repositories.get(name)!.settings.imageScanningConfiguration = scan;
    writes = [];
    await deploy();
    expect(writes).toEqual([]);
  });

  it("doesn't take over or delete a repository that has the name", async () => {
    repositories.set(name, newRepository());
    await expect(deploy()).rejects.toThrow("already exists");
    await destroy();
    expect(calls()).toEqual(["CreateRepository"]);
  });

  it("never deletes images", async () => {
    await deploy();
    repositories.get(name)!.images = 1;
    writes = [];
    await expect(destroy()).rejects.toThrow("still has images");
    expect(writes).toEqual([["DeleteRepository", { repositoryName: name }]]);
    repositories.get(name)!.images = 0;
    await destroy();
    expect(repositories.size).toBe(0);
  });

  it("refuses a change that would replace the repository", async () => {
    await deploy();
    writes = [];
    await expect(deploy({ RepositoryName: "shop/web" })).rejects.toThrow(
      "can't rename",
    );
    await expect(
      deploy({ EncryptionConfiguration: { encryptionType: "KMS" } }),
    ).rejects.toThrow("can't change the encryption");
    // The encryption of a repository that config doesn't say.
    await deploy({ EncryptionConfiguration: { encryptionType: "AES256" } });
    expect(writes).toEqual([]);
  });
});

const rule = (rulePriority: number) => ({
  rulePriority,
  selection: {
    tagStatus: "any",
    countType: "imageCountMoreThan",
    countNumber: rulePriority,
  },
  action: { type: "expire" },
});
const statement = (...Action: string[]) => ({
  Effect: "Allow" as const,
  Principal: { AWS: "123456789012" },
  Action,
});

describe.each([
  {
    Policy: "ECRLifecyclePolicy",
    stored: "lifecycle" as const,
    put: "PutLifecyclePolicy",
    remove: "DeleteLifecyclePolicy",
    declare: () =>
      new ECRLifecyclePolicy("policy", {
        config: {
          RepositoryName: name,
          Policy: { rules: [rule(2), rule(1)] },
        },
      }),
    otherForm: { rules: [rule(1), rule(2)] },
    theirs: { rules: [rule(3)] },
  },
  {
    Policy: "ECRRepositoryPolicy",
    stored: "policy" as const,
    put: "SetRepositoryPolicy",
    remove: "DeleteRepositoryPolicy",
    declare: () =>
      new ECRRepositoryPolicy("policy", {
        config: {
          RepositoryName: name,
          Policy: {
            Version: "2012-10-17",
            Statement: [statement("ecr:BatchGetImage")],
          },
        },
      }),
    otherForm: {
      Statement: {
        ...statement(),
        Action: "ecr:BatchGetImage",
        Principal: { AWS: "arn:aws:iam::123456789012:root" },
      },
      Version: "2012-10-17",
    },
    theirs: { Version: "2012-10-17", Statement: [statement("ecr:*")] },
  },
])("$Policy", ({ stored, put, remove, declare, otherForm, theirs }) => {
  beforeEach(() => void repositories.set(name, newRepository()));
  const deploy = () => run("deploy", () => void declare());
  const live = () => repositories.get(name)![stored];
  const setLive = (document: object) => {
    repositories.get(name)![stored] = JSON.stringify(document);
  };

  it("refuses a repository that already has one, and keeps it", async () => {
    setLive(theirs);
    await expect(deploy()).rejects.toThrow("already has a");
    await destroy();
    expect(writes).toEqual([]);
    expect(live()).toBe(JSON.stringify(theirs));
  });

  it("repairs drift, but ignores another form of the same policy", async () => {
    await deploy();
    const ours = live();
    setLive(otherForm);
    await deploy();
    expect(calls()).toEqual([put]);
    setLive(theirs);
    await deploy();
    expect(calls()).toEqual([put, put]);
    expect(live()).toBe(ours);
    await destroy();
    expect(live()).toBeUndefined();
    expect(calls()).toEqual([put, put, remove]);
  });

  it("counts as gone when the repository is gone", async () => {
    await deploy();
    repositories.clear();
    await destroy();
    expect(repositories.size).toBe(0);
  });
});
