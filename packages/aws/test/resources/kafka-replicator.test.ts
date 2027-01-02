import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KafkaReplicator } from "src/resources/kafka";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const clusterArn = (name: string) =>
  `arn:aws:kafka:us-west-2:123456789012:cluster/${name}/1`;
const ReplicatorArn = "arn:aws:kafka:us-west-2:123456789012:replicator/copy/1";

let replicator: Record<string, any> | undefined;
/** The states that the next reads return before `RUNNING`. */
let states: string[];
/** How many of the next reads don't find the replicator yet. */
let lag: number;
/** The state that the next create ends in. */
let ends: string;
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const missing = () => awsError("NotFoundException", "Missing.", 404);
const fail = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const live = () => {
  if (!replicator) throw missing();
  return replicator;
};

beforeEach(() => {
  replicator = undefined;
  states = [];
  lag = 0;
  ends = "RUNNING";
  failures = {};
  let version = 0;
  fake = fakeDeploys(sdkClient("kafka", "KafkaClient"), [KafkaReplicator], {
    CreateReplicator(input) {
      fail("CreateReplicator");
      if (replicator) throw awsError("ConflictException", "Name taken.", 409);
      const aliases = input.KafkaClusters.map(
        (cluster: any, index: number) => ({
          ...cluster,
          KafkaClusterAlias: `cluster-${index}`,
        }),
      );
      const aliasOf = (arn: string) =>
        aliases.find(
          (cluster: any) => cluster.AmazonMskCluster.MskClusterArn === arn,
        ).KafkaClusterAlias;
      replicator = {
        ...input,
        ReplicatorArn,
        CurrentVersion: "K0",
        ReplicatorState: ends,
        StateInfo:
          ends === "FAILED"
            ? { Code: "NETWORK", Message: "No route." }
            : undefined,
        KafkaClusters: aliases,
        ReplicationInfoList: input.ReplicationInfoList.map(
          ({ SourceKafkaClusterArn, TargetKafkaClusterArn, ...flow }: any) => ({
            ...flow,
            SourceKafkaClusterAlias: aliasOf(SourceKafkaClusterArn),
            TargetKafkaClusterAlias: aliasOf(TargetKafkaClusterArn),
          }),
        ),
      };
      states = ["CREATING"];
      fail("CreateReplicator after");
      return { ReplicatorArn };
    },
    DescribeReplicator() {
      if (lag > 0) {
        lag--;
        throw missing();
      }
      const ReplicatorState = states.shift();
      if (ReplicatorState === "GONE") replicator = undefined;
      return { ...live(), ...(ReplicatorState && { ReplicatorState }) };
    },
    UpdateReplicationInfo(input) {
      const target = live();
      expect(states).toEqual([]);
      expect(input.CurrentVersion).toBe(target.CurrentVersion);
      fail("UpdateReplicationInfo");
      if (input.LogDelivery) target.LogDelivery = input.LogDelivery;
      else {
        const alias = target.KafkaClusters.find(
          (cluster: any) =>
            cluster.AmazonMskCluster.MskClusterArn ===
            input.SourceKafkaClusterArn,
        ).KafkaClusterAlias;
        const flow = target.ReplicationInfoList.find(
          (entry: any) => entry.SourceKafkaClusterAlias === alias,
        );
        Object.assign(flow.TopicReplication, input.TopicReplication);
        Object.assign(
          flow.ConsumerGroupReplication,
          input.ConsumerGroupReplication,
        );
      }
      target.CurrentVersion = `K${++version}`;
      states = ["UPDATING"];
    },
    DeleteReplicator({ CurrentVersion }) {
      expect(CurrentVersion).toBe(live().CurrentVersion);
      fail("DeleteReplicator");
      states = ["DELETING", "GONE"];
    },
    TagResource({ Tags }) {
      Object.assign(live().Tags, Tags);
    },
    UntagResource({ TagKeys }) {
      for (const key of TagKeys) delete live().Tags[key];
    },
  });
});

afterEach(() => fake.restore());

type Config = ConstructorParameters<typeof KafkaReplicator>[1]["config"];

const flow = (source: string, target: string, topics = ["orders"]) => ({
  SourceKafkaClusterArn: clusterArn(source),
  TargetKafkaClusterArn: clusterArn(target),
  TargetCompressionType: "NONE" as const,
  TopicReplication: {
    TopicsToReplicate: topics,
    TopicsToExclude: [],
    CopyTopicConfigurations: true,
    CopyAccessControlListsForTopics: true,
    DetectAndCopyNewTopics: true,
  },
  ConsumerGroupReplication: {
    ConsumerGroupsToReplicate: [".*"],
    ConsumerGroupsToExclude: [],
    DetectAndCopyNewConsumerGroups: true,
    SynchroniseConsumerGroupOffsets: true,
  },
});
const cluster = (name: string) => ({
  AmazonMskCluster: { MskClusterArn: clusterArn(name) },
  VpcConfig: { SubnetIds: ["subnet-1", "subnet-2"] },
});
const base = {
  ReplicatorName: "copy",
  Description: "Copies the orders",
  KafkaClusters: [cluster("west"), cluster("east")],
  ServiceExecutionRoleArn: "arn:aws:iam::123456789012:role/copy",
  ReplicationInfoList: [flow("west", "east")],
} satisfies Config;
const deploy = (config: Partial<Config> = {}) =>
  fake.deploy(() => {
    new KafkaReplicator("replicator", { config: { ...base, ...config } });
  });
const calls = () => fake.takeWrites().map(([call]) => call);
const inputs = () => fake.takeWrites().map(([, input]) => input);
const logs = (Enabled: boolean) => ({
  ReplicatorLogDelivery: {
    CloudWatchLogs: { Enabled, LogGroup: "replicator" },
  },
});

describe("KafkaReplicator", () => {
  it("creates, tags and deletes a replicator", async () => {
    await deploy({ Tags: { team: "a", old: "x" } });
    await deploy({ Tags: { team: "a", old: "x" } });
    expect(calls()).toEqual(["CreateReplicator"]);
    await deploy({ Tags: { team: "b" } });
    expect(calls()).toEqual(["UntagResource", "TagResource"]);
    expect(replicator!.Tags).toEqual({ team: "b" });
    await fake.destroy();
    expect(calls()).toEqual(["DeleteReplicator"]);
    expect(replicator).toBeUndefined();
  });

  it("waits until MSK finds the new replicator", async () => {
    lag = 2;
    await deploy();
    await deploy();
    expect(calls()).toEqual(["CreateReplicator"]);
  });

  it("updates each flow and the logs in a call of its own", async () => {
    const both = [flow("west", "east"), flow("east", "west")];
    await deploy({ ReplicationInfoList: both });
    calls();
    const firehose = { Enabled: true, DeliveryStream: "stream" };
    replicator!.LogDelivery = {
      ReplicatorLogDelivery: { Firehose: firehose },
    };
    const config = {
      ReplicationInfoList: [
        flow("west", "east", ["orders", "carts"]),
        flow("east", "west", ["users"]),
      ],
      LogDelivery: logs(true),
    };
    await deploy(config);
    const sent = inputs();
    expect(sent.map(({ CurrentVersion }) => CurrentVersion)).toEqual([
      "K0",
      "K1",
      "K2",
    ]);
    expect(sent[0]).toEqual({
      ReplicatorArn,
      CurrentVersion: "K0",
      SourceKafkaClusterArn: clusterArn("west"),
      TargetKafkaClusterArn: clusterArn("east"),
      TopicReplication: config.ReplicationInfoList[0]!.TopicReplication,
      ConsumerGroupReplication:
        config.ReplicationInfoList[0]!.ConsumerGroupReplication,
    });
    // The destination that someone else added stays.
    expect(replicator!.LogDelivery.ReplicatorLogDelivery).toEqual({
      CloudWatchLogs: { Enabled: true, LogGroup: "replicator" },
      Firehose: firehose,
    });
    await deploy(config);
    expect(calls()).toEqual([]);
  });

  it("restores the topics that someone changed", async () => {
    await deploy();
    calls();
    const [live] = replicator!.ReplicationInfoList;
    live.TopicReplication.TopicsToReplicate = [".*"];
    await deploy();
    expect(calls()).toEqual(["UpdateReplicationInfo"]);
    expect(live.TopicReplication.TopicsToReplicate).toEqual(["orders"]);
  });

  it("finishes the updates after a failed one", async () => {
    await deploy();
    calls();
    const config = {
      ReplicationInfoList: [flow("west", "east", ["carts"])],
      LogDelivery: logs(true),
    };
    failures.UpdateReplicationInfo = [
      awsError("ForbiddenException", "No access.", 403),
    ];
    await expect(deploy(config)).rejects.toThrow("No access.");
    calls();
    await deploy(config);
    expect(calls()).toEqual(["UpdateReplicationInfo", "UpdateReplicationInfo"]);
  });

  it("doesn't take over a replicator", async () => {
    failures["CreateReplicator after"] = [
      awsError("InternalServerErrorException", "Internal.", 500),
    ];
    await expect(deploy()).rejects.toThrow("Internal.");
    states = [];
    await expect(deploy()).rejects.toThrow("doesn't take over a replicator");
    await fake.destroy().catch(() => {});
    expect(replicator).toBeDefined();
  });

  it("reports a failed replicator, and can delete it", async () => {
    ends = "FAILED";
    await expect(deploy()).rejects.toThrow("FAILED. NETWORK: No route.");
    calls();
    await fake.destroy();
    expect(calls()).toEqual(["DeleteReplicator"]);
    expect(replicator).toBeUndefined();
  });

  it.each<[string, Partial<Config>, string]>([
    ["the name", { ReplicatorName: "other" }, "Cannot replace"],
    ["the description", { Description: "New" }, "Cannot replace"],
    [
      "the clusters",
      { KafkaClusters: [cluster("west"), cluster("north")] },
      "Cannot replace",
    ],
    [
      "the compression",
      {
        ReplicationInfoList: [
          { ...flow("west", "east"), TargetCompressionType: "GZIP" },
        ],
      },
      "only when it creates the replicator",
    ],
    [
      "the direction",
      { ReplicationInfoList: [flow("east", "west")] },
      "only when it creates the replicator",
    ],
    ["the logs to nothing", { LogDelivery: undefined }, "might keep"],
  ])("refuses to change %s", async (_, change, message) => {
    await deploy({ LogDelivery: logs(true) });
    calls();
    await expect(
      deploy({ LogDelivery: logs(true), ...change }),
    ).rejects.toThrow(message);
    expect(calls()).toEqual([]);
  });

  it("refuses a flow between other clusters", async () => {
    await expect(
      deploy({ ReplicationInfoList: [flow("west", "north")] }),
    ).rejects.toThrow("which KafkaClusters doesn't have");
    expect(calls()).toEqual([]);
  });

  it.each([
    [
      "a password",
      {
        ClientAuthentication: {
          SaslScram: { Mechanism: "SHA512" as const, SecretArn: "hunter2" },
        },
      },
      "and not the secret itself",
    ],
    [
      "a private key",
      {
        EncryptionInTransit: {
          EncryptionType: "TLS" as const,
          RootCaCertificate: "-----BEGIN PRIVATE KEY-----",
        },
      },
      "without a private key",
    ],
    [
      "credentials in a URL",
      {
        ClientAuthentication: {
          SaslOAuthBearer: {
            TokenEndpointUrl: "https://user:hunter2@example.com/token",
            TokenEndpointAuthenticationMethod: "POST" as any,
          },
        },
      },
      "without credentials or a query",
    ],
  ])("refuses %s", async (_, settings, message) => {
    const config = {
      KafkaClusters: [cluster("west"), { ...cluster("east"), ...settings }],
    };
    const failed = deploy(config);
    await expect(failed).rejects.toThrow(message);
    await expect(failed).rejects.not.toThrow("hunter2");
    expect(calls()).toEqual([]);
    expect(JSON.stringify(fake.events)).not.toContain("hunter2");
  });
});
