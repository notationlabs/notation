import { sources } from "@notation/std/resources";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OpenSearchDomain } from "src/resources/opensearch";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const name = "shop";
const arn = `arn:aws:es:us-west-2:123456789012:domain/${name}`;
const keyArn =
  "arn:aws:kms:us-west-2:123456789012:key/0a1b2c3d-0000-0000-0000-000000000000";

let domain: Record<string, any> | undefined;
let tags: { Key: string; Value: string }[];
/** The states that the next reads return before `Active`. */
let states: string[];
/** The results of the next changes. Others are completed. */
let results: object[];
let failures: Record<string, Error[]>;
let upgrade: Record<string, any> | undefined;
let fake: ReturnType<typeof fakeDeploys>;

const live = () => {
  if (!domain) throw awsError("ResourceNotFoundException", "No domain", 409);
  return domain;
};
const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
/** What AWS keeps of settings, without what it never returns. */
const stored = ({ DomainName: _name, TagList: _tags, ...input }: any) => {
  const settings = structuredClone(input);
  const security = settings.AdvancedSecurityOptions;
  delete security?.MasterUserOptions;
  delete security?.SAMLOptions?.MasterUserName;
  delete security?.SAMLOptions?.MasterBackendRole;
  return settings;
};

beforeEach(() => {
  domain = undefined;
  tags = [];
  states = [];
  results = [];
  failures = {};
  upgrade = undefined;
  vi.stubEnv("MASTER_PASSWORD", "first-Secret-1");
  fake = fakeDeploys(
    sdkClient("opensearch", "OpenSearchClient"),
    [OpenSearchDomain],
    {
      CreateDomain(input) {
        if (domain) {
          throw awsError("ResourceAlreadyExistsException", "Exists", 409);
        }
        domain = stored(input);
        tags = input.TagList ?? [];
        states = ["Creating", "Creating"];
        failing("CreateDomain");
      },
      DescribeDomain() {
        const target = live();
        const status = states.shift() ?? "Active";
        if (status === "GONE") {
          domain = undefined;
          live();
        }
        const { AutoTuneOptions: _autoTune, ...settings } = target;
        return {
          DomainStatus: {
            ...settings,
            DomainId: `123456789012/${name}`,
            DomainName: name,
            ARN: arn,
            DomainProcessingStatus: status,
            Deleted: status === "Deleting",
            ...(status !== "Creating" &&
              (target.VPCOptions
                ? { Endpoints: { vpc: "vpc-shop.es.amazonaws.com" } }
                : { Endpoint: "search-shop.es.amazonaws.com" })),
          },
        };
      },
      DescribeDomainConfig: () => ({
        DomainConfig: { AutoTuneOptions: { Options: live().AutoTuneOptions } },
      }),
      UpdateDomainConfig(input) {
        failing("UpdateDomainConfig");
        const result: any = results[0] ?? { ConfigChangeStatus: "Completed" };
        if (result.ConfigChangeStatus === "Completed") {
          Object.assign(live(), stored(input));
        }
        return {
          DomainConfig: { ChangeProgressDetails: { ChangeId: "change-1" } },
        };
      },
      DescribeDomainChangeProgress({ ChangeId }) {
        expect(ChangeId).toBe("change-1");
        return {
          ChangeProgressStatus: results.shift() ?? {
            ConfigChangeStatus: "Completed",
          },
        };
      },
      UpgradeDomain({ TargetVersion }) {
        failing("UpgradeDomain");
        upgrade = { version: TargetVersion, reads: 0, ...upgrade };
      },
      GetUpgradeStatus() {
        if (upgrade!.fails) {
          return { UpgradeStep: "UPGRADE", StepStatus: "FAILED" };
        }
        // The check before an upgrade can be done long before the upgrade is.
        if (++upgrade!.reads === 2) live().EngineVersion = upgrade!.version;
        return { UpgradeStep: "PRE_UPGRADE_CHECK", StepStatus: "SUCCEEDED" };
      },
      ListTags: () => ({ TagList: tags }),
      AddTags({ TagList }) {
        const added = new Set(TagList.map(({ Key }: any) => Key));
        tags = [...tags.filter(({ Key }) => !added.has(Key)), ...TagList];
      },
      RemoveTags({ TagKeys }) {
        tags = tags.filter(({ Key }) => !TagKeys.includes(Key));
      },
      DeleteDomain() {
        live();
        states = ["Active", "Deleting", "Deleting", "GONE"];
      },
    },
  );
});

afterEach(() => fake.restore());

type Config = NonNullable<
  ConstructorParameters<typeof OpenSearchDomain>[1]
>["config"];
const base = {
  DomainName: name,
  EngineVersion: "OpenSearch_2.17",
} satisfies Config;
const policy = (Action: string | string[]) => ({
  Version: "2012-10-17" as const,
  Statement: [
    {
      Effect: "Allow" as const,
      Principal: { AWS: "arn:aws:iam::123456789012:role/shop" },
      Action,
      Resource: `${arn}/*`,
    },
  ],
});
const full = {
  ...base,
  EngineMode: "GENERAL",
  ClusterConfig: {
    InstanceType: "r6g.large.search",
    InstanceCount: 3,
    DedicatedMasterEnabled: true,
    DedicatedMasterType: "m6g.large.search",
    DedicatedMasterCount: 3,
    ZoneAwarenessEnabled: true,
    ZoneAwarenessConfig: { AvailabilityZoneCount: 3 },
    WarmEnabled: true,
    WarmType: "ultrawarm1.medium.search",
    WarmCount: 2,
    ColdStorageOptions: { Enabled: true },
  },
  EBSOptions: {
    EBSEnabled: true,
    VolumeType: "gp3",
    VolumeSize: 100,
    Iops: 3000,
    Throughput: 125,
  },
  AccessPolicies: policy("es:ESHttp*"),
  VPCOptions: {
    SubnetIds: ["subnet-1", "subnet-2", "subnet-3"],
    SecurityGroupIds: ["sg-1"],
  },
  EncryptionAtRestOptions: {
    Enabled: true,
    KmsKeyId: "0a1b2c3d-0000-0000-0000-000000000000",
  },
  NodeToNodeEncryptionOptions: { Enabled: true },
  LogPublishingOptions: {
    ES_APPLICATION_LOGS: {
      Enabled: true,
      CloudWatchLogsLogGroupArn:
        "arn:aws:logs:us-west-2:123456789012:log-group:shop",
    },
  },
  DomainEndpointOptions: {
    EnforceHTTPS: true,
    TLSSecurityPolicy: "Policy-Min-TLS-1-2-PFS-2023-10",
    CustomEndpointEnabled: true,
    CustomEndpoint: "search.example.com",
    CustomEndpointCertificateArn:
      "arn:aws:acm:us-west-2:123456789012:certificate/1",
  },
  AdvancedSecurityOptions: {
    Enabled: true,
    SAMLOptions: {
      Enabled: true,
      Idp: { MetadataContent: "<xml/>", EntityId: "https://idp.example.com" },
      MasterBackendRole: "admins",
    },
  },
  MasterUserARN: "arn:aws:iam::123456789012:role/admin",
  AutoTuneOptions: {
    DesiredState: "ENABLED",
    MaintenanceSchedules: [
      {
        StartAt: "2027-02-01T02:00:00Z",
        Duration: { Value: 2, Unit: "HOURS" },
        CronExpressionForRecurrence: "cron(0 2 ? * SUN *)",
      },
    ],
  },
  Tags: { team: "shop" },
} satisfies Config;
const deploy = (config: Config) =>
  fake.deploy(() => {
    new OpenSearchDomain("search", { config });
  });
/** Deploys a domain with a password from a credential source. */
const deployWithPassword = (version: string, config: Partial<Config> = {}) =>
  fake.deploy(() => {
    const password = new sources.Env("password", {
      config: { key: "MASTER_PASSWORD", version },
    });
    new OpenSearchDomain("search", {
      config: {
        ...base,
        AdvancedSecurityOptions: {
          Enabled: true,
          InternalUserDatabaseEnabled: true,
        },
        MasterUserName: "admin",
        ...config,
        MasterUserPassword: password.credentials.value,
      } as Config,
    });
  });
const writes = () =>
  fake
    .takeWrites()
    .map(([call, { DomainName: _name, ...input }]) => [call, input]);
const calls = () => writes().map(([call]) => call);
const stateText = async () =>
  JSON.stringify([await fake.runtime.state.values(), fake.events]);

it.each([
  ["few", base, "search-shop.es.amazonaws.com"],
  ["many", full, "vpc-shop.es.amazonaws.com"],
])(
  "creates a domain with %s settings, and then changes nothing",
  async (_, config, Endpoint) => {
    await deploy(config);
    expect(calls()).toEqual(["CreateDomain"]);
    await deploy(config);
    expect(calls()).toEqual([]);
    const [record] = await fake.runtime.state.values();
    expect(record!.output).toMatchObject({ Arn: arn, Endpoint });
  },
);

it("sends policies as text and schedules as dates", async () => {
  await deploy(full);
  const [[, input]] = writes() as [[string, any]];
  expect(JSON.parse(input.AccessPolicies)).toEqual(full.AccessPolicies);
  expect(input.AutoTuneOptions.MaintenanceSchedules[0].StartAt).toEqual(
    new Date("2027-02-01T02:00:00Z"),
  );
  expect(input.AdvancedSecurityOptions.MasterUserOptions).toEqual({
    MasterUserARN: full.MasterUserARN,
  });
  expect(input.TagList).toEqual([{ Key: "team", Value: "shop" }]);
});

it("finds no change in another form of the same value", async () => {
  await deploy(full);
  writes();
  domain!.EncryptionAtRestOptions.KmsKeyId = keyArn;
  domain!.VPCOptions.SubnetIds.reverse();
  domain!.VPCOptions.VPCId = "vpc-1";
  domain!.ClusterConfig.MultiAZWithStandbyEnabled = false;
  domain!.AccessPolicies = JSON.stringify(policy(["es:ESHttp*"]));
  await deploy(full);
  expect(writes()).toEqual([]);
});

it("repairs a policy and HTTPS that someone opened", async () => {
  await deploy(full);
  writes();
  domain!.AccessPolicies = JSON.stringify({
    ...policy("es:*"),
    Statement: [{ ...policy("es:*").Statement[0], Principal: "*" }],
  });
  domain!.DomainEndpointOptions.EnforceHTTPS = false;
  await deploy(full);
  expect(JSON.parse(domain!.AccessPolicies)).toEqual(full.AccessPolicies);
  expect(domain!.DomainEndpointOptions.EnforceHTTPS).toBe(true);
  expect(calls()).toEqual(["UpdateDomainConfig"]);
});

it("sends the live members that config leaves out, but not outputs", async () => {
  const config = {
    ...base,
    ClusterConfig: { InstanceCount: 2 },
    VPCOptions: { SubnetIds: ["subnet-1"] },
  };
  await deploy(config);
  writes();
  domain!.ClusterConfig.InstanceType = "r6g.large.search";
  domain!.VPCOptions.SecurityGroupIds = ["sg-default"];
  domain!.VPCOptions.AvailabilityZones = ["us-west-2a"];
  await deploy({
    ...config,
    ClusterConfig: { InstanceCount: 3 },
    VPCOptions: { SubnetIds: ["subnet-2"] },
  });
  expect(writes()).toEqual([
    [
      "UpdateDomainConfig",
      {
        ClusterConfig: { InstanceType: "r6g.large.search", InstanceCount: 3 },
        VPCOptions: {
          SubnetIds: ["subnet-2"],
          SecurityGroupIds: ["sg-default"],
        },
      },
    ],
  ]);
});

it("drops what a switch or another volume type makes useless", async () => {
  await deploy(full);
  writes();
  await deploy({
    ...full,
    ClusterConfig: {
      ...full.ClusterConfig,
      DedicatedMasterEnabled: false,
      DedicatedMasterType: undefined,
      DedicatedMasterCount: undefined,
    },
    EBSOptions: { EBSEnabled: true, VolumeType: "gp2", VolumeSize: 100 },
  });
  const [[, input]] = writes() as [[string, any]];
  expect(input.ClusterConfig.DedicatedMasterType).toBeUndefined();
  expect(input.ClusterConfig.WarmType).toBe("ultrawarm1.medium.search");
  expect(input.EBSOptions).toEqual({
    EBSEnabled: true,
    VolumeType: "gp2",
    VolumeSize: 100,
  });
});

it("changes the settings, the version and the tags, one after the other", async () => {
  await deploy(full);
  writes();
  await deploy({
    ...full,
    EngineVersion: "OpenSearch_2.19",
    ClusterConfig: { ...full.ClusterConfig, InstanceCount: 6 },
    Tags: { stage: "dev" },
  });
  expect(calls()).toEqual([
    "UpdateDomainConfig",
    "UpgradeDomain",
    "RemoveTags",
    "AddTags",
  ]);
  expect(domain).toMatchObject({
    EngineVersion: "OpenSearch_2.19",
    ClusterConfig: { InstanceCount: 6 },
  });
  expect(tags).toEqual([{ Key: "stage", Value: "dev" }]);
});

it("reports why a change failed, and tries it again", async () => {
  await deploy(base);
  writes();
  results = [
    { ConfigChangeStatus: "Validating" },
    {
      ConfigChangeStatus: "ValidationFailed",
      ValidationFailures: [{ Code: "NoIps", Message: "No free addresses" }],
    },
  ];
  const config = { ...base, ClusterConfig: { InstanceCount: 2 } };
  await expect(deploy(config)).rejects.toThrow(
    /ValidationFailed.*NoIps: No free addresses/,
  );
  await deploy(config);
  expect(domain!.ClusterConfig).toEqual({ InstanceCount: 2 });
  expect(calls()).toEqual(["UpdateDomainConfig", "UpdateDomainConfig"]);
});

it("doesn't wait for a decision that only a person can make", async () => {
  await deploy(base);
  results = [{ ConfigChangeStatus: "PendingUserInput" }];
  await expect(
    deploy({ ...base, ClusterConfig: { InstanceCount: 2 } }),
  ).rejects.toThrow("Decide about it in OpenSearch Service");
});

it("reports an upgrade that failed, and never goes back", async () => {
  await deploy(base);
  writes();
  upgrade = { fails: true };
  const config = { ...base, EngineVersion: "OpenSearch_2.19" };
  await expect(deploy(config)).rejects.toThrow("The step UPGRADE failed");
  // Deploy made the upgrade once, and not in each attempt.
  expect(calls()).toEqual(["UpgradeDomain"]);

  // Someone else upgraded it.
  domain!.EngineVersion = "OpenSearch_2.19";
  await expect(deploy(base)).rejects.toThrow(
    "Set EngineVersion to OpenSearch_2.19",
  );
  await deploy(config);
  await expect(
    deploy({ ...base, EngineVersion: "Elasticsearch_7.10" }),
  ).rejects.toThrow("Set EngineVersion to OpenSearch_2.19");
  expect(calls()).toEqual([]);
});

it.each<[Partial<Config>, string]>([
  [{ DomainName: "other" }, "can't change DomainName"],
  [{ EngineMode: "OPTIMIZED" }, "can't change EngineMode"],
  [{ VPCOptions: undefined }, "how to remove VPCOptions"],
  [{ AccessPolicies: undefined }, "how to remove AccessPolicies"],
  [{ MasterUserARN: undefined }, "how to remove the master user"],
  [{ EBSOptions: { EBSEnabled: true } }, "how to remove EBSOptions."],
  [
    { EncryptionAtRestOptions: { Enabled: false } },
    "can't turn off EncryptionAtRestOptions",
  ],
  [
    { NodeToNodeEncryptionOptions: { Enabled: false } },
    "can't turn off NodeToNodeEncryptionOptions",
  ],
  [
    { AdvancedSecurityOptions: { Enabled: false } },
    "can't turn off AdvancedSecurityOptions",
  ],
  [
    { EncryptionAtRestOptions: { Enabled: true, KmsKeyId: "other" } },
    "change the KMS key",
  ],
  [
    { ClusterConfig: { ...full.ClusterConfig, WarmEnabled: false } },
    "turn off ClusterConfig.WarmEnabled",
  ],
  [
    {
      ClusterConfig: {
        ...full.ClusterConfig,
        ColdStorageOptions: { Enabled: false },
      },
    },
    "turn off ClusterConfig.ColdStorageOptions.Enabled",
  ],
])("refuses %j before any call", async (change, message) => {
  await deploy(full);
  writes();
  await expect(deploy({ ...full, ...change } as Config)).rejects.toThrow(
    message,
  );
  expect(writes()).toEqual([]);
});

it("refuses to move a public domain into a VPC, or back to IPv4", async () => {
  await deploy({ ...base, IPAddressType: "dualstack" });
  writes();
  await expect(
    deploy({
      ...base,
      IPAddressType: "dualstack",
      VPCOptions: { SubnetIds: ["subnet-1"] },
    }),
  ).rejects.toThrow("move a public domain into a VPC");
  await expect(deploy({ ...base, IPAddressType: "ipv4" })).rejects.toThrow(
    "from dualstack back to ipv4",
  );
  expect(writes()).toEqual([]);
});

it("accepts warm storage that someone turned off in AWS", async () => {
  await deploy(full);
  writes();
  domain!.ClusterConfig.WarmEnabled = false;
  domain!.ClusterConfig.ColdStorageOptions = { Enabled: false };
  await deploy({
    ...full,
    ClusterConfig: {
      ...full.ClusterConfig,
      WarmEnabled: false,
      WarmType: undefined,
      WarmCount: undefined,
      ColdStorageOptions: { Enabled: false },
    },
  });
  expect(domain!.ClusterConfig.WarmEnabled).toBe(false);
});

it("sends a new password, and keeps both out of the state", async () => {
  await deployWithPassword("1");
  const [[, created]] = writes() as [[string, any]];
  expect(created.AdvancedSecurityOptions.MasterUserOptions).toEqual({
    MasterUserName: "admin",
    MasterUserPassword: "first-Secret-1",
  });
  await deployWithPassword("1");
  expect(writes()).toEqual([]);

  // A change of another setting leaves the master user as it is.
  const federated = {
    AdvancedSecurityOptions: {
      Enabled: true,
      InternalUserDatabaseEnabled: true,
      IAMFederationOptions: { Enabled: true },
    },
  };
  await deployWithPassword("1", federated);
  const [[, changed]] = writes() as [[string, any]];
  expect(changed.AdvancedSecurityOptions).not.toHaveProperty(
    "MasterUserOptions",
  );

  vi.stubEnv("MASTER_PASSWORD", "second-Secret-2");
  await deployWithPassword("2", federated);
  const [[, updated]] = writes() as [[string, any]];
  expect(updated.AdvancedSecurityOptions.MasterUserOptions).toEqual({
    MasterUserName: "admin",
    MasterUserPassword: "second-Secret-2",
  });
  expect(await stateText()).not.toMatch(/first-Secret-1|second-Secret-2/);
});

it("refuses a new user name without a new password", async () => {
  await deployWithPassword("1");
  writes();
  await expect(
    deployWithPassword("1", { MasterUserName: "root" }),
  ).rejects.toThrow("needs a new MasterUserPassword too");
  expect(writes()).toEqual([]);
});

it.each<[string, Partial<Config>, string]>([
  [
    "a password as plain text",
    { MasterUserName: "admin", MasterUserPassword: "plain-Secret-3" },
    "MasterUserPassword must be a credential",
  ],
  ["a name alone", { MasterUserName: "admin" }, "together"],
])("refuses %s", async (_, config, message) => {
  const error = await deploy({ ...base, ...config } as Config).catch(
    (caught: Error) => caught,
  );
  expect(String(error)).toContain(message);
  expect(String(error) + (await stateText())).not.toContain("plain-Secret-3");
  expect(writes()).toEqual([]);
});

it("refuses a credential for the other params", async () => {
  await expect(
    fake.deploy(() => {
      const secret = new sources.Env("name", {
        config: { key: "MASTER_PASSWORD", version: "1" },
      });
      new OpenSearchDomain("search", {
        config: {
          ...base,
          MasterUserName: secret.credentials.value,
        } as Config,
      });
    }),
  ).rejects.toThrow(/MasterUserName of .* can't take a credential/);
});

it("never takes over or deletes a domain that it didn't create", async () => {
  domain = stored(base);
  await expect(deploy(base)).rejects.toThrow("Refusing to take over");
  await fake.destroy();
  expect(domain).toBeDefined();
  expect(writes()).toEqual([]);

  // Someone else creates it between the read and the create.
  domain = undefined;
  failures.CreateDomain = [
    awsError("ResourceAlreadyExistsException", "Exists", 409),
  ];
  await expect(deploy(base)).rejects.toThrow("Exists");
  await fake.destroy().catch(() => {});
  expect(domain).toBeDefined();
  expect(calls()).toEqual(["CreateDomain"]);
});

it("doesn't own a domain whose create got no answer", async () => {
  failures.CreateDomain = [awsError("InternalException", "Oops", 500)];
  await expect(deploy(base)).rejects.toThrow();
  await expect(deploy(base)).rejects.toThrow();
  await fake.destroy().catch(() => {});
  expect(domain).toBeDefined();
  expect(calls()).toEqual(["CreateDomain"]);
});

it("waits for a delete, which it requests once", async () => {
  await deploy(base);
  writes();
  await fake.destroy();
  expect(domain).toBeUndefined();
  expect(calls()).toEqual(["DeleteDomain"]);
});

it("creates a domain again that someone deleted", async () => {
  await deploy(base);
  domain = undefined;
  writes();
  await deploy(base);
  expect(calls()).toEqual(["CreateDomain"]);
});

it("stops when AWS isolates the domain", async () => {
  await deploy(base);
  states = ["Isolated"];
  await expect(deploy(base)).rejects.toThrow("is Isolated");
});
