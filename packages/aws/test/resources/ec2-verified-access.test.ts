import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BaseResource } from "@notation/resource";
import {
  EC2VerifiedAccessGroup,
  EC2VerifiedAccessInstance,
} from "src/resources/ec2";
import { lostReply, settle } from "../settle";
import { fakeDeploys, refusal } from "./fake-deploy";

const answers: Record<string, (input: any) => any> = {};
let fake: ReturnType<typeof fakeDeploys>;

beforeEach(() => {
  for (const name of Object.keys(answers)) delete answers[name];
  fake = fakeDeploys("ec2", "EC2Client", answers, [
    EC2VerifiedAccessGroup,
    EC2VerifiedAccessInstance,
  ]);
  answers.CreateTags = answers.DeleteTags = () => {};
});
afterEach(() => fake.close());

describe("EC2VerifiedAccessInstance", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof EC2VerifiedAccessInstance>[1]
  >["config"];
  const VerifiedAccessInstanceId = "vai-1";
  const deploy = (config: Config) =>
    fake.deploy(() => void new EC2VerifiedAccessInstance("access", { config }));
  const drift = (config: Config) =>
    fake.deployWithDrift(
      () => void new EC2VerifiedAccessInstance("access", { config }),
    );
  let instance: Record<string, any> | undefined;
  let logs: Record<string, any>;

  beforeEach(() => {
    instance = undefined;
    logs = {};
    const save = ({ CidrEndpointsCustomSubDomain: SubDomain, ...rest }: any) =>
      Object.assign((instance ??= {}), rest, {
        CidrEndpointsCustomSubDomain: SubDomain && {
          SubDomain,
          Nameservers: ["ns-1.example.com"],
        },
      });
    answers.CreateVerifiedAccessInstance = ({
      TagSpecifications,
      ClientToken: _token,
      ...settings
    }) => {
      save({
        ...settings,
        VerifiedAccessInstanceId,
        Tags: TagSpecifications?.[0].Tags ?? [],
      });
      return { VerifiedAccessInstance: instance };
    };
    // The instance is on the second page.
    answers.DescribeVerifiedAccessInstances = ({ NextToken }) =>
      NextToken
        ? { VerifiedAccessInstances: instance ? [instance] : [] }
        : {
            VerifiedAccessInstances: [{ VerifiedAccessInstanceId: "vai-9" }],
            NextToken: "more",
          };
    answers.DescribeVerifiedAccessInstanceLoggingConfigurations = () => ({
      LoggingConfigurations: [{ VerifiedAccessInstanceId, AccessLogs: logs }],
    });
    answers.ModifyVerifiedAccessInstance = ({ ClientToken: _, ...settings }) =>
      void save(settings);
    answers.ModifyVerifiedAccessInstanceLoggingConfiguration = ({
      AccessLogs,
    }) => {
      logs = AccessLogs;
    };
    answers.DeleteVerifiedAccessInstance = () => {
      instance = undefined;
    };
  });

  const logging: Config = {
    AccessLogs: {
      S3: { Enabled: true, BucketName: "logs" },
      LogVersion: "ocsf-0.1",
    },
  };

  it("makes an instance with logs, then finds nothing to change", async () => {
    const config: Config = {
      ...logging,
      Description: "Staff",
      FIPSEnabled: true,
      CidrEndpointsCustomSubDomain: "db.example.com",
      Tags: { team: "it" },
    };
    await deploy(config);
    expect(fake.writes).toEqual([
      [
        "CreateVerifiedAccessInstance",
        {
          Description: "Staff",
          FIPSEnabled: true,
          CidrEndpointsCustomSubDomain: "db.example.com",
          ClientToken: expect.any(String),
          TagSpecifications: [
            {
              ResourceType: "verified-access-instance",
              Tags: [{ Key: "team", Value: "it" }],
            },
          ],
        },
      ],
      [
        "ModifyVerifiedAccessInstanceLoggingConfiguration",
        {
          VerifiedAccessInstanceId,
          AccessLogs: {
            S3: { Enabled: true, BucketName: "logs" },
            CloudWatchLogs: { Enabled: false },
            KinesisDataFirehose: { Enabled: false },
            LogVersion: "ocsf-0.1",
            IncludeTrustContext: false,
          },
        },
      ],
    ]);
    await drift(config);
    expect(fake.calls()).toHaveLength(2);
    expect((await fake.record("access")).output.Nameservers).toEqual([
      "ns-1.example.com",
    ]);
    await fake.destroy();
    expect(instance).toBeUndefined();
  });

  it("deletes the new instance if EC2 refuses the logs", async () => {
    answers.ModifyVerifiedAccessInstanceLoggingConfiguration = () => {
      throw refusal("InvalidParameterValue", 400, "The bucket doesn't exist");
    };
    await expect(deploy(logging)).rejects.toThrow();
    expect(fake.reported()).toContain("The bucket doesn't exist");
    expect(instance).toBeUndefined();
  });

  it("makes one instance when the reply is lost", async () => {
    const createOne = answers.CreateVerifiedAccessInstance!;
    let attempts = 0;
    answers.CreateVerifiedAccessInstance = (input) => {
      const created = createOne(input);
      if (++attempts === 1) throw lostReply();
      return created;
    };
    const resource: BaseResource = new EC2VerifiedAccessInstance("access", {
      config: {},
    });
    await settle((context) => resource.create({}, context) as Promise<any>);
    const [first, second] = fake.writes.map(([, input]) => input.ClientToken);
    expect(first).toBe(second);
  });

  it("turns off what someone turned on outside deploy", async () => {
    await deploy(logging);
    logs.CloudWatchLogs = { Enabled: true, LogGroup: "elsewhere" };
    logs.IncludeTrustContext = true;
    await drift(logging);
    expect(logs).toMatchObject({
      S3: { Enabled: true, BucketName: "logs" },
      CloudWatchLogs: { Enabled: false },
      IncludeTrustContext: false,
    });
  });

  it("turns the logs on again", async () => {
    await deploy(logging);
    logs.S3 = { Enabled: false };
    await drift(logging);
    expect(logs.S3).toEqual({ Enabled: true, BucketName: "logs" });
  });

  it("sends back what config doesn't have", async () => {
    await deploy({ Description: "Staff" });
    instance!.CidrEndpointsCustomSubDomain = { SubDomain: "set.example.com" };
    await deploy({ Description: "All staff" });
    expect(fake.writes.at(-1)![1]).toMatchObject({
      Description: "All staff",
      CidrEndpointsCustomSubDomain: "set.example.com",
    });
  });

  it("keeps the log settings that config doesn't have", async () => {
    const S3 = { Enabled: true, BucketName: "logs" } as const;
    await deploy({ AccessLogs: { S3 } });
    logs.S3 = { ...S3, Prefix: "theirs/", BucketOwner: "123456789012" };
    logs.LogVersion = "ocsf-0.1";
    await deploy({ AccessLogs: { S3, IncludeTrustContext: true } });
    expect(logs).toMatchObject({
      S3: { ...S3, Prefix: "theirs/", BucketOwner: "123456789012" },
      LogVersion: "ocsf-0.1",
      IncludeTrustContext: true,
    });
    // Another bucket can have another owner.
    await deploy({ AccessLogs: { S3: { ...S3, BucketName: "other" } } });
    expect(logs.S3).toEqual({ ...S3, BucketName: "other", Prefix: "theirs/" });
  });

  it.each<[string, Config, Config, string]>([
    ["the description", { Description: "a" }, {}, "remove Description"],
    ["the logs", logging, {}, "would go on logging"],
    [
      "the log version",
      logging,
      { AccessLogs: { S3: { Enabled: true, BucketName: "logs" } } },
      "remove AccessLogs",
    ],
    [
      "the prefix",
      { AccessLogs: { S3: { Enabled: true, BucketName: "l", Prefix: "p" } } },
      { AccessLogs: { S3: { Enabled: true, BucketName: "l" } } },
      "remove AccessLogs.S3.Prefix",
    ],
    ["FIPS", {}, { FIPSEnabled: true }, "untested resource"],
  ])("refuses to remove or change %s", async (_, before, after, message) => {
    await deploy(before);
    const calls = fake.calls().length;
    await expect(deploy(after)).rejects.toThrow(message);
    expect(fake.calls()).toHaveLength(calls);
  });

  it("can stop the logs to a bucket with a prefix", async () => {
    await deploy({
      AccessLogs: { S3: { Enabled: true, BucketName: "l", Prefix: "p" } },
    });
    await deploy({ AccessLogs: { S3: { Enabled: false } } });
    expect(logs.S3).toEqual({ Enabled: false });
  });
});

describe("EC2VerifiedAccessGroup", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof EC2VerifiedAccessGroup>[1]
  >["config"];
  const VerifiedAccessGroupId = "vagr-1";
  const PolicyDocument = "permit(principal, action, resource);\n";
  const config: Config = { VerifiedAccessInstanceId: "vai-1", PolicyDocument };
  const deploy = (changes: Partial<Config> = {}) =>
    fake.deploy(
      () =>
        void new EC2VerifiedAccessGroup("apps", {
          config: { ...config, ...changes },
        }),
    );
  const drift = (changes: Partial<Config> = {}) =>
    fake.deployWithDrift(
      () =>
        void new EC2VerifiedAccessGroup("apps", {
          config: { ...config, ...changes },
        }),
    );
  let group: Record<string, any> | undefined;
  let policy: Record<string, any>;

  beforeEach(() => {
    group = undefined;
    answers.CreateVerifiedAccessGroup = ({
      TagSpecifications,
      PolicyDocument,
      ClientToken: _token,
      ...settings
    }) => {
      group = {
        ...settings,
        VerifiedAccessGroupId,
        VerifiedAccessGroupArn: "arn:group",
        Tags: TagSpecifications?.[0].Tags ?? [],
      };
      policy = {
        PolicyEnabled: Boolean(PolicyDocument),
        PolicyDocument: PolicyDocument?.trim(),
      };
      return { VerifiedAccessGroup: group };
    };
    answers.DescribeVerifiedAccessGroups = () => ({
      VerifiedAccessGroups: group ? [group] : [],
    });
    answers.GetVerifiedAccessGroupPolicy = () => policy;
    answers.ModifyVerifiedAccessGroup = ({ ClientToken: _, ...settings }) =>
      void Object.assign(group!, settings);
    answers.ModifyVerifiedAccessGroupPolicy = ({
      SseSpecification,
      PolicyEnabled,
      PolicyDocument,
    }) => {
      policy = { PolicyEnabled, PolicyDocument };
      Object.assign(group!, { SseSpecification });
    };
    answers.DeleteVerifiedAccessGroup = () => {
      group!.DeletionTime = "2027-01-02T00:00:00Z";
    };
  });

  const encryption = {
    CustomerManagedKeyEnabled: true,
    KmsKeyArn: "arn:key",
  } as const;

  it("makes a group, then finds nothing to change", async () => {
    await deploy({ SseSpecification: encryption });
    await drift({ SseSpecification: encryption });
    expect(fake.writes).toEqual([
      [
        "CreateVerifiedAccessGroup",
        {
          ...config,
          SseSpecification: encryption,
          ClientToken: expect.any(String),
        },
      ],
    ]);
    await fake.destroy();
    await fake.destroy();
    expect(fake.calls()).toHaveLength(2);
  });

  it.each([
    ["disabled", { PolicyEnabled: false, PolicyDocument }],
    ["removed", { PolicyEnabled: false }],
    ["replaced", { PolicyEnabled: true, PolicyDocument: "permit(all);" }],
  ])("restores a policy that was %s, with the same key", async (_, live) => {
    await deploy({ SseSpecification: encryption });
    policy = live;
    await drift({ SseSpecification: encryption });
    expect(fake.writes.at(-1)).toEqual([
      "ModifyVerifiedAccessGroupPolicy",
      {
        VerifiedAccessGroupId,
        PolicyEnabled: true,
        PolicyDocument,
        SseSpecification: encryption,
      },
    ]);
  });

  it("keeps a key and a policy that config doesn't have", async () => {
    await deploy({ PolicyDocument: undefined });
    policy = { PolicyEnabled: true, PolicyDocument: "permit(all);" };
    await deploy({ PolicyDocument: undefined, SseSpecification: encryption });
    expect(policy).toEqual({
      PolicyEnabled: true,
      PolicyDocument: "permit(all);",
    });
    await deploy({
      PolicyDocument: undefined,
      SseSpecification: encryption,
      VerifiedAccessInstanceId: "vai-2",
    });
    expect(group).toMatchObject({
      VerifiedAccessInstanceId: "vai-2",
      SseSpecification: encryption,
    });
  });

  it.each<[string, Partial<Config>, Partial<Config>, string]>([
    ["policy", {}, { PolicyDocument: undefined }, "without a policy"],
    ["key", { SseSpecification: encryption }, {}, "remove SseSpecification"],
    ["description", { Description: "a" }, {}, "remove Description"],
  ])("refuses to remove the %s", async (_, before, after, message) => {
    await deploy(before);
    await expect(deploy(after)).rejects.toThrow(message);
    expect(fake.calls()).toHaveLength(1);
  });
});
