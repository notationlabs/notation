import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  KafkaCluster,
  KafkaClusterPolicy,
  KafkaScramSecretAssociation,
  KafkaTopic,
} from "src/resources/kafka";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);
vi.mock("src/resources/utils/wait-long", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

const arn = "arn:aws:kafka:us-west-2:123456789012:cluster/shop/1";

let cluster: Record<string, any> | undefined;
/** The states that the next reads of the cluster return before its own. */
let states: string[];
let policy: { Policy: string; CurrentVersion: string } | undefined;
let secrets: string[];
let topic: Record<string, any> | undefined;
/** What DescribeTopic returns for the next reads, which lags. */
let staleTopics: (object | undefined)[];
/** The errors of the next calls. A call without one succeeds. */
let failures: Record<string, (Error | undefined)[]>;
/** The results of the next operations. Others are successful. */
let results: object[];
let operations: Record<string, any>;
let fake: ReturnType<typeof fakeDeploys>;

const missing = () => awsError("NotFoundException", "", 404);
const live = () => {
  if (!cluster) throw missing();
  return cluster;
};
const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
let count = 0;
const change =
  (call: string, apply: (provisioned: any, input: any) => void) =>
  (input: any) => {
    failing(call);
    const target = live();
    expect(states).toEqual([]);
    expect(input.CurrentVersion).toBe(target.CurrentVersion);
    const result: any = results.shift() ?? {
      OperationState: "UPDATE_COMPLETE",
    };
    if (result.OperationState === "UPDATE_COMPLETE") {
      apply(target.Provisioned, input);
    }
    target.CurrentVersion = `K${++count}`;
    states = ["UPDATING"];
    const ClusterOperationArn = `operation-${count}`;
    operations[ClusterOperationArn] = { reads: 0, result };
    return { ClusterOperationArn };
  };

beforeEach(() => {
  cluster = policy = topic = undefined;
  states = [];
  secrets = [];
  staleTopics = [];
  failures = {};
  results = [];
  operations = {};
  fake = fakeDeploys(
    sdkClient("kafka", "KafkaClient"),
    [KafkaCluster, KafkaClusterPolicy, KafkaScramSecretAssociation, KafkaTopic],
    {
      CreateClusterV2({ ClusterName, Tags, Provisioned, Serverless }) {
        if (cluster) throw awsError("ConflictException", "Name taken.", 409);
        const { KafkaVersion, ConfigurationInfo, ...rest } = Provisioned ?? {};
        cluster = {
          ClusterArn: arn,
          ClusterName,
          Tags,
          Serverless,
          CurrentVersion: "K0",
          State: "ACTIVE",
          Provisioned: Provisioned && {
            ZookeeperConnectString: "z-1:2181",
            ...rest,
            CurrentBrokerSoftwareInfo: {
              KafkaVersion,
              ConfigurationArn: ConfigurationInfo?.Arn,
              ConfigurationRevision: ConfigurationInfo?.Revision,
            },
          },
        };
        states = ["CREATING", "CREATING"];
        failing("CreateClusterV2");
        return { ClusterArn: arn };
      },
      DescribeClusterV2() {
        const target = live();
        const State = states.shift() ?? target.State;
        if (State === "GONE") {
          cluster = undefined;
          live();
        }
        return { ClusterInfo: { StateInfo: {}, ...target, State } };
      },
      DescribeClusterOperationV2({ ClusterOperationArn }) {
        const operation = operations[ClusterOperationArn];
        return {
          ClusterOperationInfo: {
            OperationType: "UPDATE",
            ...(operation.reads++ === 0
              ? { OperationState: "UPDATE_IN_PROGRESS" }
              : operation.result),
          },
        };
      },
      UpdateSecurity: change(
        "UpdateSecurity",
        (target, { ClientAuthentication, EncryptionInfo }) => {
          target.ClientAuthentication = ClientAuthentication;
          Object.assign(
            target.EncryptionInfo.EncryptionInTransit,
            EncryptionInfo.EncryptionInTransit,
          );
        },
      ),
      UpdateConnectivity: change(
        "UpdateConnectivity",
        (target, { ConnectivityInfo }) => {
          target.BrokerNodeGroupInfo.ConnectivityInfo = ConnectivityInfo;
        },
      ),
      UpdateClusterKafkaVersion: change(
        "UpdateClusterKafkaVersion",
        (target, { TargetKafkaVersion, ConfigurationInfo }) => {
          target.CurrentBrokerSoftwareInfo = {
            KafkaVersion: TargetKafkaVersion,
            ConfigurationArn: ConfigurationInfo?.Arn,
            ConfigurationRevision: ConfigurationInfo?.Revision,
          };
        },
      ),
      UpdateClusterConfiguration: change(
        "UpdateClusterConfiguration",
        (target, { ConfigurationInfo }) => {
          Object.assign(target.CurrentBrokerSoftwareInfo, {
            ConfigurationArn: ConfigurationInfo.Arn,
            ConfigurationRevision: ConfigurationInfo.Revision,
          });
        },
      ),
      UpdateMonitoring: change(
        "UpdateMonitoring",
        (target, { CurrentVersion: _, ClusterArn: _arn, ...rest }) => {
          delete target.EnhancedMonitoring;
          delete target.OpenMonitoring;
          delete target.LoggingInfo;
          Object.assign(target, rest);
        },
      ),
      UpdateRebalancing: change(
        "UpdateRebalancing",
        (target, { Rebalancing }) => {
          target.Rebalancing = Rebalancing;
        },
      ),
      UpdateBrokerType: change(
        "UpdateBrokerType",
        (target, { TargetInstanceType }) => {
          target.BrokerNodeGroupInfo.InstanceType = TargetInstanceType;
        },
      ),
      UpdateStorage: change("UpdateStorage", (target, { StorageMode }) => {
        target.StorageMode = StorageMode;
      }),
      UpdateBrokerStorage: change(
        "UpdateBrokerStorage",
        (target, { TargetBrokerEBSVolumeInfo: [info] }) => {
          target.BrokerNodeGroupInfo.StorageInfo = {
            EbsStorageInfo: {
              VolumeSize: info.VolumeSizeGB,
              ProvisionedThroughput: info.ProvisionedThroughput,
            },
          };
        },
      ),
      UpdateBrokerCount: change(
        "UpdateBrokerCount",
        (target, { TargetNumberOfBrokerNodes }) => {
          target.NumberOfBrokerNodes = TargetNumberOfBrokerNodes;
        },
      ),
      TagResource({ Tags }) {
        live().Tags = { ...live().Tags, ...Tags };
      },
      UntagResource({ TagKeys }) {
        for (const key of TagKeys) delete live().Tags[key];
      },
      DeleteCluster() {
        live();
        states = ["ACTIVE", "DELETING", "GONE"];
      },

      GetClusterPolicy() {
        if (!cluster || !policy) throw missing();
        return policy;
      },
      PutClusterPolicy({ Policy, CurrentVersion }) {
        failing("PutClusterPolicy");
        expect(CurrentVersion).toBe(policy?.CurrentVersion);
        policy = { Policy, CurrentVersion: `P${++count}` };
      },
      DeleteClusterPolicy() {
        if (!policy) throw missing();
        policy = undefined;
      },

      // Two pages, to check that the read takes both.
      ListScramSecrets({ NextToken }) {
        live();
        failing("ListScramSecrets");
        return NextToken
          ? { SecretArnList: secrets.slice(8) }
          : {
              SecretArnList: secrets.slice(0, 8),
              NextToken: secrets.length > 8 ? "2" : undefined,
            };
      },
      BatchAssociateScramSecret({ SecretArnList }) {
        failing("BatchAssociateScramSecret");
        expect(SecretArnList.length).toBeLessThanOrEqual(10);
        const bad = SecretArnList.filter((entry: string) =>
          entry.includes("bad"),
        );
        secrets.push(
          ...SecretArnList.filter((entry: string) => !bad.includes(entry)),
        );
        failing("BatchAssociateScramSecret after it took effect");
        return {
          UnprocessedScramSecrets: bad.map((SecretArn: string) => ({
            SecretArn,
            ErrorCode: "InvalidSecretKmsKey",
            ErrorMessage: "Uses the default key",
          })),
        };
      },
      BatchDisassociateScramSecret({ SecretArnList }) {
        failing("BatchDisassociateScramSecret");
        secrets = secrets.filter((entry) => !SecretArnList.includes(entry));
      },

      DescribeTopic() {
        const answer = staleTopics.length > 0 ? staleTopics.shift() : topic;
        if (!answer) throw missing();
        return answer;
      },
      CreateTopic({ ClusterArn: _, ...rest }) {
        if (topic) throw awsError("TopicExistsException", "It exists.", 409);
        topic = { ...rest, TopicArn: "topic-arn", Status: "ACTIVE" };
        staleTopics = [undefined, { ...topic, Status: "CREATING" }];
        failing("CreateTopic");
      },
      UpdateTopic({ PartitionCount }) {
        staleTopics = [{ ...topic }, { ...topic, Status: "UPDATING" }];
        topic!.PartitionCount = PartitionCount;
      },
      DeleteTopic() {
        staleTopics = [{ ...topic }, { ...topic, Status: "DELETING" }];
        topic = undefined;
      },
    },
  );
});

afterEach(() => fake.restore());

type Config = NonNullable<
  ConstructorParameters<typeof KafkaCluster>[1]
>["config"];
const on = { Enabled: true };
const off = { Enabled: false };
const base = {
  ClusterName: "shop",
  KafkaVersion: "3.8.x",
  NumberOfBrokerNodes: 2,
  BrokerNodeGroupInfo: {
    InstanceType: "kafka.m7g.large",
    ClientSubnets: ["subnet-1", "subnet-2"],
    SecurityGroups: ["sg-1"],
    StorageInfo: { EbsStorageInfo: { VolumeSize: 100 } },
  },
  ClientAuthentication: {
    Sasl: { Iam: on, Scram: off },
    Tls: off,
    Unauthenticated: off,
  },
  EncryptionInfo: { EncryptionInTransit: { ClientBroker: "TLS" } },
} satisfies Config;
const serverless = {
  ClusterName: "shop",
  Serverless: {
    VpcConfigs: [{ SubnetIds: ["subnet-1", "subnet-2"] }],
    ClientAuthentication: { Sasl: { Iam: on } },
  },
} satisfies Config;
const deploy = (config: Config) =>
  fake.deploy(() => {
    new KafkaCluster("cluster", { config });
  });
const calls = () => fake.takeWrites().map(([call]) => call);
/** The calls, without the version and the ARN that each update sends. */
const writes = () =>
  fake
    .takeWrites()
    .map(([call, { ClusterArn: _, CurrentVersion: _version, ...input }]) => [
      call,
      input,
    ]);

it.each<[string, Config]>([
  ["provisioned", { ...base, Tags: { team: "shop" } }],
  ["serverless", serverless],
])("creates a %s cluster, and then changes nothing", async (_, config) => {
  await deploy(config);
  expect(calls()).toEqual(["CreateClusterV2"]);
  await deploy(config);
  expect(calls()).toEqual([]);
});

it.each<[Partial<Config>, string]>([
  [{ Serverless: serverless.Serverless }, "A serverless cluster has no"],
  [{ KafkaVersion: undefined }, "Set KafkaVersion"],
  [
    { ConnectivityInfo: { PublicAccess: { Type: "SERVICE_PROVIDED_EIPS" } } },
    "PublicAccess only after it has created",
  ],
])("refuses a create that can't work: %#", async (edit, message) => {
  await expect(deploy({ ...base, ...edit } as Config)).rejects.toThrow(message);
  expect(calls()).toEqual([]);
});

it("makes one update for each kind of change, one after the other", async () => {
  await deploy(base);
  writes();
  const configuration = { Arn: "configuration", Revision: 2 };
  const config: Config = {
    ...base,
    KafkaVersion: "3.9.x",
    NumberOfBrokerNodes: 4,
    BrokerNodeGroupInfo: {
      ...base.BrokerNodeGroupInfo,
      InstanceType: "kafka.m7g.xlarge",
      StorageInfo: { EbsStorageInfo: { VolumeSize: 200 } },
    },
    ClientAuthentication: {
      ...base.ClientAuthentication,
      Sasl: { Iam: on, Scram: on },
    },
    ConfigurationInfo: configuration,
    ConnectivityInfo: { PublicAccess: { Type: "SERVICE_PROVIDED_EIPS" } },
    EnhancedMonitoring: "PER_BROKER",
    StorageMode: "TIERED",
    Tags: { team: "shop" },
  };
  await deploy(config);
  expect(writes()).toEqual([
    [
      "UpdateSecurity",
      {
        ClientAuthentication: config.ClientAuthentication,
        EncryptionInfo: { EncryptionInTransit: { ClientBroker: "TLS" } },
      },
    ],
    ["UpdateConnectivity", { ConnectivityInfo: config.ConnectivityInfo }],
    [
      "UpdateClusterKafkaVersion",
      { TargetKafkaVersion: "3.9.x", ConfigurationInfo: configuration },
    ],
    ["UpdateMonitoring", { EnhancedMonitoring: "PER_BROKER" }],
    ["UpdateBrokerType", { TargetInstanceType: "kafka.m7g.xlarge" }],
    ["UpdateStorage", { StorageMode: "TIERED" }],
    [
      "UpdateBrokerStorage",
      {
        TargetBrokerEBSVolumeInfo: [
          { KafkaBrokerNodeId: "ALL", VolumeSizeGB: 200 },
        ],
      },
    ],
    ["UpdateBrokerCount", { TargetNumberOfBrokerNodes: 4 }],
    ["TagResource", { ResourceArn: arn, Tags: { team: "shop" } }],
  ]);
  await deploy(config);
  expect(writes()).toEqual([]);

  // Access from the internet ends before the sign-in changes.
  await deploy({
    ...config,
    ConnectivityInfo: undefined,
    ClientAuthentication: {
      ...base.ClientAuthentication,
      Unauthenticated: on,
    },
  });
  expect(writes()).toEqual([
    [
      "UpdateConnectivity",
      { ConnectivityInfo: { PublicAccess: { Type: "DISABLED" } } },
    ],
    ["UpdateSecurity", expect.anything()],
  ]);
}, 30_000);

it("closes access that someone opened", async () => {
  await deploy(base);
  calls();
  cluster!.Provisioned.ClientAuthentication.Unauthenticated = on;
  cluster!.Provisioned.BrokerNodeGroupInfo.ConnectivityInfo = {
    PublicAccess: { Type: "SERVICE_PROVIDED_EIPS" },
  };
  await deploy(base);
  expect(calls()).toEqual(["UpdateConnectivity", "UpdateSecurity"]);
  expect(cluster!.Provisioned.ClientAuthentication.Unauthenticated).toEqual(
    off,
  );
});

it("sends back the monitoring that someone else set", async () => {
  await deploy(base);
  calls();
  const LoggingInfo = {
    BrokerLogs: { S3: { Enabled: true, Bucket: "logs" } },
  };
  cluster!.Provisioned.LoggingInfo = LoggingInfo;
  await deploy({ ...base, EnhancedMonitoring: "PER_BROKER" });
  expect(cluster!.Provisioned.LoggingInfo).toEqual(LoggingInfo);
});

it("accepts disks that MSK grew and a version that it upgraded", async () => {
  await deploy(base);
  calls();
  const { Provisioned } = cluster!;
  Provisioned.BrokerNodeGroupInfo.StorageInfo.EbsStorageInfo.VolumeSize = 300;
  Provisioned.CurrentBrokerSoftwareInfo.KafkaVersion = "3.9.x";
  await deploy(base);
  expect(calls()).toEqual([]);
  // A change of the throughput doesn't shrink them.
  await deploy({
    ...base,
    BrokerNodeGroupInfo: {
      ...base.BrokerNodeGroupInfo,
      StorageInfo: {
        EbsStorageInfo: {
          VolumeSize: 100,
          ProvisionedThroughput: { Enabled: true, VolumeThroughput: 250 },
        },
      },
    },
  });
  expect(
    Provisioned.BrokerNodeGroupInfo.StorageInfo.EbsStorageInfo.VolumeSize,
  ).toBe(300);
});

const group = base.BrokerNodeGroupInfo;
it.each<[Partial<Config>, string]>([
  [{ ClusterName: "other" }, "uses ClusterName only"],
  [{ KafkaVersion: "3.7.x" }, "can't go back to 3.7.x"],
  [{ NumberOfBrokerNodes: 1 }, "doesn't remove any"],
  [{ StorageMode: "LOCAL" }, "doesn't turn off tiered storage"],
  [{ ConfigurationInfo: undefined }, "MSK might keep ConfigurationInfo"],
  [
    { BrokerNodeGroupInfo: { ...group, ClientSubnets: ["subnet-3"] } },
    "uses BrokerNodeGroupInfo.ClientSubnets only",
  ],
  [
    { BrokerNodeGroupInfo: { ...group, InstanceType: "express.m7g.large" } },
    "Upgrade the cluster in MSK",
  ],
  [
    {
      BrokerNodeGroupInfo: {
        ...group,
        StorageInfo: { EbsStorageInfo: { VolumeSize: 50 } },
      },
    },
    "can't make them smaller",
  ],
])("refuses a change that could lose data: %#", async (edit, message) => {
  const config: Config = {
    ...base,
    StorageMode: "TIERED",
    ConfigurationInfo: { Arn: "configuration", Revision: 1 },
  };
  await deploy(config);
  calls();
  await expect(deploy({ ...config, ...edit } as Config)).rejects.toThrow(
    message,
  );
  expect(calls()).toEqual([]);
});

it("accepts the same subnets in another order", async () => {
  await deploy(base);
  calls();
  await deploy({
    ...base,
    BrokerNodeGroupInfo: { ...group, ClientSubnets: ["subnet-2", "subnet-1"] },
  });
  expect(calls()).toEqual([]);
});

it("refuses to change the kind of a cluster", async () => {
  await deploy(base);
  calls();
  await expect(deploy(serverless)).rejects.toThrow("uses Serverless only");
  expect(calls()).toEqual([]);
});

it("reports an operation that failed, and tries it again", async () => {
  await deploy(base);
  calls();
  results = [
    {
      OperationState: "UPDATE_FAILED",
      ErrorInfo: { ErrorCode: "InternalError", ErrorString: "No capacity" },
    },
  ];
  const config = { ...base, NumberOfBrokerNodes: 4 };
  await expect(deploy(config)).rejects.toThrow(
    /UPDATE_FAILED.*InternalError: No capacity/,
  );
  await deploy(config);
  expect(cluster!.Provisioned.NumberOfBrokerNodes).toBe(4);
  expect(calls()).toEqual(["UpdateBrokerCount", "UpdateBrokerCount"]);
});

it("doesn't take over a cluster with the name", async () => {
  cluster = { ClusterArn: arn, State: "ACTIVE" };
  await expect(deploy(base)).rejects.toThrow("doesn't take over");
  await fake.destroy();
  expect(cluster).toBeDefined();
  cluster = undefined;
  calls();
  failures.CreateClusterV2 = [
    awsError("InternalServerErrorException", "Oops", 500),
  ];
  await expect(deploy(base)).rejects.toThrow();
  await expect(deploy(base)).rejects.toThrow();
  await fake.destroy().catch(() => {});
  expect(cluster).toBeDefined();
  expect(calls()).not.toContain("DeleteCluster");
});

it("sends the delete once, also for a cluster that failed", async () => {
  const deployed = deploy(base);
  while (!cluster) await new Promise((resolve) => setImmediate(resolve));
  cluster.State = "FAILED";
  cluster.StateInfo = { Code: "BadSubnet", Message: "No free IPs" };
  await expect(deployed).rejects.toThrow(/FAILED.*BadSubnet: No free IPs/);
  calls();
  await fake.destroy();
  expect(cluster).toBeUndefined();
  expect(calls()).toEqual(["DeleteCluster"]);
});

const allow = (account: string) => ({
  Version: "2012-10-17" as const,
  Statement: [
    {
      Effect: "Allow" as const,
      Principal: { AWS: account },
      Action: ["kafka:CreateVpcConnection"],
      Resource: arn,
    },
  ],
});
const existing = () => {
  cluster = { ClusterArn: arn, State: "ACTIVE" };
};
const deployPolicy = (account = "123456789012") =>
  fake.deploy(() => {
    new KafkaClusterPolicy("policy", {
      config: { ClusterArn: arn, Policy: allow(account) },
    });
  });

it("writes the policy of a cluster, and repairs it", async () => {
  existing();
  await deployPolicy();
  // AWS returns an account as the ARN of its root.
  policy!.Policy = JSON.stringify(allow("arn:aws:iam::123456789012:root"));
  calls();
  await deployPolicy();
  expect(calls()).toEqual([]);
  policy!.Policy = JSON.stringify(allow("*"));
  await deployPolicy();
  expect(JSON.parse(policy!.Policy)).toEqual(allow("123456789012"));
  await fake.destroy();
  expect(policy).toBeUndefined();
});

it("doesn't replace a policy that it didn't write", async () => {
  existing();
  policy = {
    Policy: JSON.stringify(allow("999999999999")),
    CurrentVersion: "1",
  };
  await expect(deployPolicy()).rejects.toThrow("already has a policy");
  await fake.destroy();
  expect(policy).toBeDefined();
  expect(calls()).toEqual([]);
});

const secret = (name: string) =>
  `arn:aws:secretsmanager:us-west-2:123456789012:secret:AmazonMSK_${name}`;
const deploySecrets = (...names: string[]) =>
  fake.deploy(() => {
    new KafkaScramSecretAssociation("users", {
      config: { ClusterArn: arn, SecretArnList: names.map(secret) },
    });
  });

it("associates secrets in batches, and changes only the difference", async () => {
  existing();
  const many = Array.from({ length: 12 }, (_, i) => `u${i}`);
  await deploySecrets(...many);
  expect(calls()).toEqual([
    "BatchAssociateScramSecret",
    "BatchAssociateScramSecret",
  ]);
  secrets.reverse();
  await deploySecrets(...many);
  expect(calls()).toEqual([]);

  secrets.push(secret("intruder"));
  await deploySecrets(...many.slice(1), "new");
  expect(fake.takeWrites()).toEqual([
    [
      "BatchAssociateScramSecret",
      { ClusterArn: arn, SecretArnList: [secret("new")] },
    ],
    [
      "BatchDisassociateScramSecret",
      { ClusterArn: arn, SecretArnList: [secret("u0"), secret("intruder")] },
    ],
  ]);
  secrets.push(secret("other"));
  await fake.destroy();
  expect(secrets).toEqual([secret("other")]);
});

it("undoes a create that MSK did only in part", async () => {
  existing();
  await expect(deploySecrets("a", "bad")).rejects.toThrow(
    /were not associated.*InvalidSecretKmsKey: Uses the default key/,
  );
  expect(secrets).toEqual([]);
  await deploySecrets("a");
  await expect(deploySecrets("a", "bad")).rejects.toThrow("didn't associate");
  expect(secrets).toEqual([secret("a")]);
});

it("goes on with a create after a server error", async () => {
  existing();
  failures.BatchAssociateScramSecret = [
    awsError("ServiceUnavailableException", "", 503),
  ];
  await deploySecrets("a");
  expect(secrets).toEqual([secret("a")]);
});

it("keeps its own create when the next read is throttled", async () => {
  existing();
  failures["BatchAssociateScramSecret after it took effect"] = [
    awsError("ServiceUnavailableException", "", 503),
  ];
  // The first read, before the associate call, succeeds.
  failures.ListScramSecrets = [
    undefined,
    awsError("TooManyRequestsException", "", 429),
  ];
  await deploySecrets("a");
  expect(failures.ListScramSecrets).toEqual([]);
  expect(calls()).toEqual(["BatchAssociateScramSecret"]);
  expect(secrets).toEqual([secret("a")]);
  await fake.destroy();
  expect(secrets).toEqual([]);
});

it("doesn't take over secrets that it didn't associate", async () => {
  existing();
  secrets = [secret("other")];
  await expect(deploySecrets("a")).rejects.toThrow("already has 1 SCRAM");
  await fake.destroy();
  expect(secrets).toEqual([secret("other")]);
  expect(calls()).toEqual([]);
});

const topicConfig = {
  ClusterArn: arn,
  TopicName: "orders",
  PartitionCount: 3,
  ReplicationFactor: 3,
};
const deployTopic = (edit: object = {}) =>
  fake.deploy(() => {
    new KafkaTopic("topic", { config: { ...topicConfig, ...edit } });
  });

it("creates a topic, adds partitions once, and deletes it", async () => {
  await deployTopic();
  expect(calls()).toEqual(["CreateTopic"]);
  await deployTopic();
  expect(calls()).toEqual([]);
  await deployTopic({ PartitionCount: 6 });
  expect(writes()).toEqual([
    ["UpdateTopic", { TopicName: "orders", PartitionCount: 6 }],
  ]);
  await fake.destroy();
  expect(topic).toBeUndefined();
  expect(calls()).toEqual(["DeleteTopic"]);
});

it.each<[object, string]>([
  [{ PartitionCount: 1 }, "Kafka can't remove any"],
  [{ ReplicationFactor: 2 }, "only set ReplicationFactor when"],
  [{ Configs: "YQ==" }, "only set Configs when"],
  [{ TopicName: "other" }, "only set TopicName when"],
])("refuses a change that could lose messages: %#", async (edit, message) => {
  await deployTopic();
  calls();
  await expect(deployTopic(edit)).rejects.toThrow(message);
  expect(calls()).toEqual([]);
});

it("doesn't take over a topic", async () => {
  topic = { ...topicConfig, Status: "ACTIVE" };
  await expect(deployTopic()).rejects.toThrow("Refusing to take over");
  // The read can miss a topic that someone has just created.
  staleTopics = [undefined];
  await expect(deployTopic()).rejects.toThrow("Refusing to take over");
  await fake.destroy();
  expect(topic).toBeDefined();
  expect(calls()).toEqual(["CreateTopic"]);
});
