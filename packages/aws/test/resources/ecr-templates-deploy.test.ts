import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ECRPullThroughCacheRule,
  ECRRepositoryCreationTemplate,
} from "src/resources/ecr";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const role = (name: string) => `arn:aws:iam::123456789012:role/${name}`;

let templates: Record<string, any>[];
let rules: Record<string, any>[];
let lost: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const ruleOf = (prefix: string) => {
  const found = rules.find((entry) => entry.ecrRepositoryPrefix === prefix);
  if (!found) throw awsError("PullThroughCacheRuleNotFoundException");
  return found;
};
const templateOf = (prefix: string) => {
  const found = templates.find((entry) => entry.prefix === prefix);
  if (!found) throw awsError("TemplateNotFoundException");
  return found;
};
const failing = (call: string) => {
  const error = lost[call]?.shift();
  if (error) throw error;
};

beforeEach(() => {
  templates = [];
  rules = [];
  lost = {};
  fake = fakeDeploys(
    sdkClient("ecr", "ECRClient"),
    [ECRPullThroughCacheRule, ECRRepositoryCreationTemplate],
    {
      DescribeRepositoryCreationTemplates({ nextToken = "0" }) {
        const at = Number(nextToken);
        return {
          registryId: "123456789012",
          repositoryCreationTemplates: templates.slice(at, at + 1),
          nextToken: at + 1 < templates.length ? String(at + 1) : undefined,
        };
      },
      CreateRepositoryCreationTemplate(input) {
        if (templates.some(({ prefix }) => prefix === input.prefix)) {
          throw awsError("TemplateAlreadyExistsException");
        }
        templates.push(input);
        failing("CreateRepositoryCreationTemplate");
      },
      // The worst case: what the request leaves out is removed.
      UpdateRepositoryCreationTemplate(input) {
        templates[templates.indexOf(templateOf(input.prefix))] = input;
      },
      DeleteRepositoryCreationTemplate({ prefix }) {
        templates.splice(templates.indexOf(templateOf(prefix)), 1);
      },
      DescribePullThroughCacheRules: () => ({ pullThroughCacheRules: rules }),
      CreatePullThroughCacheRule: (input) => void rules.push(input),
      UpdatePullThroughCacheRule(input) {
        Object.assign(ruleOf(input.ecrRepositoryPrefix), input);
      },
      DeletePullThroughCacheRule({ ecrRepositoryPrefix }) {
        rules.splice(rules.indexOf(ruleOf(ecrRepositoryPrefix)), 1);
      },
    },
  );
});
afterEach(() => fake.restore());

const writes = () => fake.takeWrites().map(([call]) => call);

describe("ECRRepositoryCreationTemplate", () => {
  type Config = ConstructorParameters<
    typeof ECRRepositoryCreationTemplate
  >[1]["config"];
  const deploy = (config: Partial<Config> = {}) =>
    fake.deploy(() => {
      new ECRRepositoryCreationTemplate("template", {
        config: { Prefix: "shop", AppliedFor: ["CREATE_ON_PUSH"], ...config },
      });
    });
  const statement = {
    Effect: "Allow" as const,
    Principal: { AWS: "123456789012" },
    Action: ["ecr:BatchGetImage"],
  };
  const expire = (rulePriority: number) => ({
    rulePriority,
    selection: { tagStatus: "untagged", countNumber: rulePriority },
    action: { type: "expire" },
  });
  const full = {
    AppliedFor: ["CREATE_ON_PUSH" as const, "REPLICATION" as const],
    Description: "Images of the shop",
    ResourceTags: { team: "shop" },
    CustomRoleArn: role("ecr"),
    RepositoryPolicy: {
      Version: "2012-10-17" as const,
      Statement: [statement],
    },
    LifecyclePolicy: { rules: [expire(1), expire(2)] },
  };

  it("takes only a real difference for drift", async () => {
    templates = [{ prefix: "shop/api", appliedFor: ["REPLICATION"] }];
    await deploy(full);
    expect(writes()).toEqual(["CreateRepositoryCreationTemplate"]);
    const live = templateOf("shop");
    Object.assign(live, {
      appliedFor: ["REPLICATION", "CREATE_ON_PUSH"],
      imageTagMutability: "MUTABLE",
      encryptionConfiguration: { encryptionType: "AES256" },
      lifecyclePolicy: JSON.stringify({ rules: [expire(2), expire(1)] }),
      repositoryPolicy: JSON.stringify({
        Version: "2012-10-17",
        Statement: {
          ...statement,
          Principal: { AWS: "arn:aws:iam::123456789012:root" },
          Action: "ecr:BatchGetImage",
        },
      }),
    });
    await deploy(full);
    expect(writes()).toEqual([]);

    // Someone else opens the repositories to everyone.
    live.repositoryPolicy = JSON.stringify({
      Version: "2012-10-17",
      Statement: [statement, { ...statement, Principal: "*" }],
    });
    await deploy(full);
    expect(writes()).toEqual(["UpdateRepositoryCreationTemplate"]);
    expect(JSON.parse(templateOf("shop").repositoryPolicy)).toEqual(
      full.RepositoryPolicy,
    );
    await fake.destroy();
    expect(templates.map(({ prefix }) => prefix)).toEqual(["shop/api"]);
  });

  it("repairs a condition and a tag that someone added", async () => {
    await deploy(full);
    Object.assign(templateOf("shop"), {
      resourceTags: [
        { Key: "team", Value: "shop" },
        { Key: "extra", Value: "1" },
      ],
      repositoryPolicy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [{ ...statement, Condition: { Bool: { a: "true" } } }],
      }),
    });
    await deploy(full);
    const live = templateOf("shop");
    expect(live.resourceTags).toEqual([{ Key: "team", Value: "shop" }]);
    expect(JSON.parse(live.repositoryPolicy)).toEqual(full.RepositoryPolicy);
  });

  it("sends back what config doesn't set", async () => {
    await deploy({ Description: "Old" });
    templateOf("shop").imageTagMutability = "IMMUTABLE";
    await deploy({ Description: "New" });
    expect(templateOf("shop")).toMatchObject({
      description: "New",
      imageTagMutability: "IMMUTABLE",
    });
  });

  it("refuses to remove a setting or the KMS key", async () => {
    const kmsKey = "arn:aws:kms:us-west-2:123456789012:key/1a2b";
    const config = {
      ...full,
      EncryptionConfiguration: { encryptionType: "KMS" as const, kmsKey },
    };
    await deploy(config);
    fake.takeWrites();
    await expect(
      deploy({ ...config, LifecyclePolicy: undefined }),
    ).rejects.toThrow("how to remove LifecyclePolicy");
    await expect(
      deploy({ ...config, EncryptionConfiguration: { encryptionType: "KMS" } }),
    ).rejects.toThrow("how to remove EncryptionConfiguration.kmsKey");
    expect(writes()).toEqual([]);
    await deploy({
      ...config,
      EncryptionConfiguration: { encryptionType: "AES256" },
    });
    expect(writes()).toEqual(["UpdateRepositoryCreationTemplate"]);
  });

  it("refuses tags and KMS encryption without a role", async () => {
    await expect(deploy({ ResourceTags: { team: "shop" } })).rejects.toThrow(
      "ResourceTags of a repository creation template needs a CustomRoleArn",
    );
    await expect(
      deploy({ EncryptionConfiguration: { encryptionType: "KMS" } }),
    ).rejects.toThrow("needs a CustomRoleArn");
    expect(writes()).toEqual([]);
  });

  it("never takes over a template", async () => {
    templates = [{ prefix: "shop", appliedFor: ["REPLICATION"] }];
    await expect(deploy()).rejects.toThrow("already has a repository creation");
    await fake.destroy();
    expect(writes()).toEqual([]);

    templates = [];
    const error = () => awsError("ServerException", "lost", 500);
    lost.CreateRepositoryCreationTemplate = [error(), error(), error()];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow();
    await expect(fake.destroy()).rejects.toThrow("Cannot confirm");
    expect(templates).toHaveLength(1);
  });
});

describe("ECRPullThroughCacheRule", () => {
  type Config = ConstructorParameters<
    typeof ECRPullThroughCacheRule
  >[1]["config"];
  const secret = (name: string) =>
    `arn:aws:secretsmanager:us-west-2:123456789012:secret:ecr-pullthroughcache/${name}`;
  const deploy = (config: Partial<Config> = {}) =>
    fake.deploy(() => {
      new ECRPullThroughCacheRule("hub", {
        config: {
          RegistryId: "123456789012",
          EcrRepositoryPrefix: "hub",
          UpstreamRegistryUrl: "registry-1.docker.io",
          CredentialArn: secret("hub-a1b2c3"),
          ...config,
        },
      });
    });

  it("changes the credential, but refuses to remove it", async () => {
    await deploy();
    await deploy({ CredentialArn: secret("new-a1b2c3") });
    expect(ruleOf("hub").credentialArn).toBe(secret("new-a1b2c3"));
    fake.takeWrites();
    await expect(deploy({ CredentialArn: undefined })).rejects.toThrow(
      "how to remove CredentialArn",
    );
    expect(writes()).toEqual([]);
    await fake.destroy();
    expect(rules).toEqual([]);
  });

  it("refuses a rule that exists, and keeps it", async () => {
    rules = [{ registryId: "123456789012", ecrRepositoryPrefix: "hub" }];
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(rules).toHaveLength(1);
  });
});
