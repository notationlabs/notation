import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sources } from "@notation/std/resources";
import { ElastiCacheReplicationGroup } from "src/resources/elasticache";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

const ReplicationGroupId = "shop";
const ARN = "arn:aws:elasticache:us-west-2:123456789012:replicationgroup:shop";

type Live = {
  settings: Record<string, any>;
  /** The number of replicas of each shard. */
  shards: number[];
  token?: string;
  tags: any[];
  deleting?: boolean;
};
let group: Live | undefined;
/**
 * The states that the next reads return before `available`. In `joining`, the
 * group says that it is available, but it doesn't have its new replica yet.
 */
let states: string[];
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const live = () => {
  if (!group) throw awsError("ReplicationGroupNotFoundFault", "", 404);
  return group;
};
/** Answers a change, which takes two reads. */
const change =
  (call: string, run: (input: any, target: Live) => void) => (input: any) => {
    const error = failures[call]?.shift();
    if (error) throw error;
    if (states.length > 0) throw awsError("InvalidReplicationGroupStateFault");
    if (call !== "DeleteReplicationGroup") {
      expect(input.ApplyImmediately).toBe(true);
    }
    run(input, live());
    states = [
      "modifying",
      call === "IncreaseReplicaCount" ? "joining" : "modifying",
    ];
  };

const answers: Record<string, (input: any) => unknown> = {
  CreateReplicationGroup({
    Tags = [],
    AuthToken,
    NumNodeGroups = 1,
    NumCacheClusters,
    ReplicasPerNodeGroup = NumCacheClusters - 1,
    ...settings
  }) {
    group = {
      settings,
      shards: Array(NumNodeGroups).fill(ReplicasPerNodeGroup),
      token: AuthToken,
      tags: Tags,
    };
    states = ["creating", "creating"];
    const error = failures.CreateReplicationGroup?.shift();
    if (error) throw error;
  },
  DescribeReplicationGroups() {
    const { settings, shards, token, deleting } = live();
    const state = states.shift() ?? "available";
    const Status = state === "joining" ? "available" : state;
    if (deleting && Status === "available") {
      group = undefined;
      live();
    }
    const {
      ReplicationGroupDescription: Description,
      AutomaticFailoverEnabled,
      MultiAZEnabled,
      EngineVersion: _version,
      SecurityGroupIds: _groups,
      ...rest
    } = settings;
    return {
      ReplicationGroups: [
        {
          ...rest,
          Description,
          ARN,
          Status,
          AuthTokenEnabled: token !== undefined,
          AutomaticFailover: AutomaticFailoverEnabled ? "enabled" : "disabled",
          MultiAZ: MultiAZEnabled ? "enabled" : "disabled",
          ClusterEnabled: settings.ClusterMode === "enabled",
          MemberClusters: shards.flatMap((replicas, i) =>
            Array.from({ length: replicas + 1 }, (_, j) => `shop-${i}-${j}`),
          ),
          NodeGroups: shards.map((replicas, i) => ({
            NodeGroupId: `000${i + 1}`,
            PrimaryEndpoint: { Address: "primary.shop", Port: 6379 },
            NodeGroupMembers: Array(
              state === "joining" ? replicas : replicas + 1,
            ).fill({}),
          })),
        },
      ],
    };
  },
  DescribeCacheClusters({ CacheClusterId }) {
    const { settings } = live();
    return {
      CacheClusters: [
        {
          CacheClusterId,
          CacheClusterStatus: "available",
          EngineVersion: `${settings.EngineVersion ?? "8.0"}.1`,
          SecurityGroups: settings.SecurityGroupIds?.map(
            (SecurityGroupId: string) => ({ SecurityGroupId }),
          ),
        },
      ],
    };
  },
  ModifyReplicationGroup: change(
    "ModifyReplicationGroup",
    (
      {
        ReplicationGroupId: _id,
        ApplyImmediately: _now,
        AuthToken,
        AuthTokenUpdateStrategy: _strategy,
        UserGroupIdsToAdd = [],
        UserGroupIdsToRemove = [],
        ...settings
      },
      target,
    ) => {
      if (settings.AutomaticFailoverEnabled) {
        expect(target.shards[0]).toBeGreaterThan(0);
      }
      if (AuthToken) target.token = AuthToken;
      Object.assign(target.settings, settings, {
        UserGroupIds: [
          ...(target.settings.UserGroupIds ?? []),
          ...UserGroupIdsToAdd,
        ].filter((id) => !UserGroupIdsToRemove.includes(id)),
      });
    },
  ),
  IncreaseReplicaCount: change("IncreaseReplicaCount", setReplicas),
  DecreaseReplicaCount: change("DecreaseReplicaCount", (input, target) => {
    if (target.settings.AutomaticFailoverEnabled) {
      expect(input.NewReplicaCount).not.toBe(0);
    }
    setReplicas(input, target);
  }),
  ModifyReplicationGroupShardConfiguration: change(
    "ModifyReplicationGroupShardConfiguration",
    ({ NodeGroupCount }, target) => {
      while (target.shards.length < NodeGroupCount) {
        target.shards.push(target.shards[0]!);
      }
    },
  ),
  ListTagsForResource: () => ({ TagList: live().tags }),
  AddTagsToResource({ Tags }) {
    const error = failures.AddTagsToResource?.shift();
    if (error) throw error;
    live().tags = Tags;
  },
  DeleteReplicationGroup(input) {
    change("DeleteReplicationGroup", (_input, target) => {
      target.deleting = true;
    })(input);
    states = ["deleting", "deleting"];
  },
};

function setReplicas(input: any, target: Live) {
  if (input.NewReplicaCount !== undefined) {
    target.shards = [input.NewReplicaCount];
  }
  for (const { NodeGroupId, NewReplicaCount } of input.ReplicaConfiguration ??
    []) {
    target.shards[Number(NodeGroupId) - 1] = NewReplicaCount;
  }
}

beforeEach(() => {
  group = undefined;
  states = [];
  failures = {};
  fake = fakeDeploys(
    sdkClient("elasticache", "ElastiCacheClient"),
    [ElastiCacheReplicationGroup],
    answers,
  );
});

afterEach(() => fake.restore());

type Config = NonNullable<
  ConstructorParameters<typeof ElastiCacheReplicationGroup>[1]
>["config"];
const single = {
  ReplicationGroupId,
  ReplicationGroupDescription: "Shop",
  Engine: "valkey",
  CacheNodeType: "cache.t4g.micro",
  ClusterMode: "disabled",
  ReplicasPerNodeGroup: 0,
} as const;
const sharded = {
  ...single,
  ClusterMode: "enabled",
  AutomaticFailoverEnabled: true,
  NumNodeGroups: 2,
  ReplicasPerNodeGroup: 1,
} as const;
const deploy = (config: Config) =>
  fake.deploy(() => {
    new ElastiCacheReplicationGroup("cache", { config });
  });
const calls = () => fake.takeWrites().map(([call]) => call);

it.each([
  [single, { NumCacheClusters: 1 }],
  [sharded, { NumNodeGroups: 2, ReplicasPerNodeGroup: 1 }],
])("creates the nodes, and then changes nothing: %#", async (config, size) => {
  await deploy(config);
  const [[call, input]] = fake.takeWrites() as [any];
  expect(call).toBe("CreateReplicationGroup");
  const { NumCacheClusters, NumNodeGroups, ReplicasPerNodeGroup } = input;
  expect({ NumCacheClusters, NumNodeGroups, ReplicasPerNodeGroup }).toEqual({
    NumCacheClusters: undefined,
    NumNodeGroups: undefined,
    ReplicasPerNodeGroup: undefined,
    ...size,
  });
  await deploy(config);
  expect(calls()).toEqual([]);
});

it("adds replicas before failover, and removes them after it", async () => {
  await deploy(single);
  fake.takeWrites();
  const common = { ReplicationGroupId, ApplyImmediately: true };
  await deploy({
    ...single,
    ReplicasPerNodeGroup: 2,
    AutomaticFailoverEnabled: true,
  });
  await deploy({ ...single, AutomaticFailoverEnabled: false });
  expect(fake.takeWrites()).toEqual([
    ["IncreaseReplicaCount", { ...common, NewReplicaCount: 2 }],
    ["ModifyReplicationGroup", { ...common, AutomaticFailoverEnabled: true }],
    ["ModifyReplicationGroup", { ...common, AutomaticFailoverEnabled: false }],
    ["DecreaseReplicaCount", { ...common, NewReplicaCount: 0 }],
  ]);
});

it("adds shards, and repairs only the shards that differ", async () => {
  await deploy(sharded);
  fake.takeWrites();
  await deploy({ ...sharded, NumNodeGroups: 3 });
  group!.shards = [1, 0, 3];
  await deploy({ ...sharded, NumNodeGroups: 3 });
  const common = { ReplicationGroupId, ApplyImmediately: true };
  const replicas = (NodeGroupId: string) => ({
    ...common,
    ReplicaConfiguration: [{ NodeGroupId, NewReplicaCount: 1 }],
  });
  expect(fake.takeWrites()).toEqual([
    [
      "ModifyReplicationGroupShardConfiguration",
      { ...common, NodeGroupCount: 3 },
    ],
    ["IncreaseReplicaCount", replicas("0002")],
    ["DecreaseReplicaCount", replicas("0003")],
  ]);
});

it("never removes a shard", async () => {
  await deploy(sharded);
  fake.takeWrites();
  await expect(deploy({ ...sharded, NumNodeGroups: 1 })).rejects.toThrow(
    "doesn't remove shards",
  );
  // Nor one that someone else added, while it repairs something else.
  group!.shards.push(1);
  group!.settings.SnapshotRetentionLimit = 3;
  await expect(deploy(sharded)).rejects.toThrow("Set NumNodeGroups to 3");
  expect(calls()).toEqual([]);
  // A shard that someone removed in ElastiCache is fine.
  group!.shards = [1];
  await deploy({ ...sharded, NumNodeGroups: 1 });
  expect(calls()).toEqual([]);
});

it("goes on with the steps that an interrupted deploy left", async () => {
  await deploy(single);
  fake.takeWrites();
  failures.ModifyReplicationGroup = [
    awsError("InvalidParameterValueException", "No failover"),
  ];
  const config = {
    ...single,
    ReplicasPerNodeGroup: 1,
    AutomaticFailoverEnabled: true,
  };
  await expect(deploy(config)).rejects.toThrow("No failover");
  await deploy(config);
  await deploy(config);
  expect(calls()).toEqual([
    "IncreaseReplicaCount",
    "ModifyReplicationGroup",
    "ModifyReplicationGroup",
  ]);
});

it("waits for a group that isn't ready, but not forever", async () => {
  await deploy(single);
  const busy = () => awsError("InvalidReplicationGroupStateFault", "Busy");
  failures.ModifyReplicationGroup = [busy(), busy()];
  await deploy({ ...single, CacheNodeType: "cache.m7g.large" });
  expect(group!.settings.CacheNodeType).toBe("cache.m7g.large");
  failures.ModifyReplicationGroup = Array.from({ length: 20 }, busy);
  await expect(deploy(single)).rejects.toThrow("Busy");
  failures = { AddTagsToResource: [busy(), busy()] };
  const Tags = { stage: "two" };
  await deploy({ ...single, CacheNodeType: "cache.m7g.large", Tags });
  expect(group!.tags).toContainEqual({ Key: "stage", Value: "two" });
});

it("changes the user group and the logs by their difference", async () => {
  const log = {
    LogType: "slow-log",
    DestinationType: "cloudwatch-logs",
    DestinationDetails: { CloudWatchLogsDetails: { LogGroup: "/shop" } },
    LogFormat: "json",
  } as const;
  const config = {
    ...single,
    UserGroupIds: ["old"],
    LogDeliveryConfigurations: [log],
  };
  await deploy(config);
  fake.takeWrites();
  await deploy({
    ...config,
    UserGroupIds: ["new"],
    LogDeliveryConfigurations: [],
  });
  expect(fake.takeWrites()).toEqual([
    [
      "ModifyReplicationGroup",
      {
        ReplicationGroupId,
        ApplyImmediately: true,
        UserGroupIdsToAdd: ["new"],
        UserGroupIdsToRemove: ["old"],
        LogDeliveryConfigurations: [{ LogType: "slow-log", Enabled: false }],
      },
    ],
  ]);
});

it.each([
  [{ ...sharded, AutomaticFailoverEnabled: false }, "needs automatic failover"],
  [{ ...single, NumNodeGroups: 2 }, "Set NumNodeGroups to 1"],
  [{ ...single, AutomaticFailoverEnabled: true }, "needs a replica"],
])("refuses a config before the create: %#", async (config, message) => {
  await expect(deploy(config)).rejects.toThrow(message);
  expect(calls()).toEqual([]);
});

it.each<[Partial<Config>, string]>([
  [{ KmsKeyId: "other" }, "uses KmsKeyId only"],
  [{ Engine: "redis" }, "from redis to valkey"],
  [{ EngineVersion: "7.2" }, "can't go back"],
  [{ SnapshotRetentionLimit: undefined }, "Set SnapshotRetentionLimit"],
  [
    { ClusterMode: "enabled", AutomaticFailoverEnabled: true },
    "Deploy compatible",
  ],
  [
    { TransitEncryptionEnabled: true, TransitEncryptionMode: "required" },
    "preferred first",
  ],
])("refuses to lose data or to hide a setting: %o", async (edit, message) => {
  const config = {
    ...single,
    EngineVersion: "8.0",
    SnapshotRetentionLimit: 7,
  };
  await deploy(config);
  fake.takeWrites();
  await expect(deploy({ ...config, ...edit })).rejects.toThrow(message);
  expect(calls()).toEqual([]);
});

it("doesn't take over a group", async () => {
  group = { settings: { ReplicationGroupId }, shards: [0], tags: [] };
  await expect(deploy(single)).rejects.toThrow("Refusing to take over");
  await fake.destroy();
  expect(group).toBeDefined();
  expect(calls()).toEqual([]);
});

it("takes the last backup, and waits until the group is gone", async () => {
  await deploy({ ...single, FinalSnapshotIdentifier: "shop-last" });
  fake.takeWrites();
  await fake.destroy();
  expect(group).toBeUndefined();
  expect(fake.takeWrites()).toEqual([
    [
      "DeleteReplicationGroup",
      { ReplicationGroupId, FinalSnapshotIdentifier: "shop-last" },
    ],
  ]);
});

const TOKENS = ["first-auth-token-4711", "second-auth-token-0815"] as const;

const deployToken = (
  version: string,
  token: string,
  extra: Partial<Config> = {},
) => {
  vi.stubEnv("CACHE_TOKEN", token);
  return fake.deploy(() => {
    const source = new sources.Env("token", {
      config: { key: "CACHE_TOKEN", version },
    });
    new ElastiCacheReplicationGroup("cache", {
      config: {
        ...single,
        TransitEncryptionEnabled: true,
        AuthToken: source.credentials.value,
        ...extra,
      },
    });
  });
};

it("rotates the AUTH token only when its source has a new version", async () => {
  await deployToken("1", TOKENS[0]);
  expect(group!.token).toBe(TOKENS[0]);
  await deployToken("1", TOKENS[0]);
  await deployToken("1", TOKENS[0], { SnapshotRetentionLimit: 1 });
  fake.takeWrites();

  await deployToken("2", TOKENS[1], { SnapshotRetentionLimit: 1 });
  const extra = {
    SnapshotRetentionLimit: 1,
    AuthTokenUpdateStrategy: "SET" as const,
  };
  await expect(deployToken("2", TOKENS[1], extra)).rejects.toThrow(
    "also change the version",
  );
  await deployToken("3", TOKENS[1], extra);
  const common = {
    ReplicationGroupId,
    ApplyImmediately: true,
    AuthToken: TOKENS[1],
  };
  expect(fake.takeWrites()).toEqual([
    [
      "ModifyReplicationGroup",
      { ...common, AuthTokenUpdateStrategy: "ROTATE" },
    ],
    ["ModifyReplicationGroup", { ...common, AuthTokenUpdateStrategy: "SET" }],
  ]);
});

it("sends a new AUTH token after all other steps", async () => {
  await deployToken("1", TOKENS[0], sharded);
  fake.takeWrites();
  failures.ModifyReplicationGroupShardConfiguration = [
    awsError("InvalidParameterValueException", "No shards"),
  ];
  const config = { ...sharded, NumNodeGroups: 3 };
  await expect(deployToken("2", TOKENS[1], config)).rejects.toThrow(
    "No shards",
  );
  expect(group!.token).toBe(TOKENS[0]);
  await deployToken("2", TOKENS[1], config);
  expect(group!.token).toBe(TOKENS[1]);
  expect(calls()).toEqual([
    "ModifyReplicationGroupShardConfiguration",
    "ModifyReplicationGroupShardConfiguration",
    "ModifyReplicationGroup",
  ]);
});

it("sets a token that someone turned off, and doesn't turn one off", async () => {
  await deployToken("1", TOKENS[0]);
  group!.token = undefined;
  await deployToken("1", TOKENS[0]);
  expect(group!.token).toBe(TOKENS[0]);

  const without = { ...single, TransitEncryptionEnabled: true };
  await expect(deploy(without)).rejects.toThrow("doesn't remove an AUTH token");
  expect(group!.token).toBe(TOKENS[0]);
  group!.token = undefined;
  await deploy(without);
  expect(group!.token).toBeUndefined();
});

it("keeps the AUTH token out of the state, the events and the errors", async () => {
  const echo = (token: string) =>
    awsError("InvalidParameterValueException", `Bad token ${token}`);
  const errors: unknown[] = [];
  const keep = (error: unknown) => void errors.push(error);

  failures.CreateReplicationGroup = [echo(TOKENS[0])];
  await deployToken("1", TOKENS[0]).catch(keep);
  group = undefined;
  await deployToken("1", TOKENS[0]);
  failures.ModifyReplicationGroup = [echo(TOKENS[1])];
  await deployToken("2", TOKENS[1]).catch(keep);
  await deployToken("2", TOKENS[1]);
  expect(errors).toHaveLength(2);

  const seen = JSON.stringify([
    await fake.runtime.state.values(),
    fake.events,
    errors.map((error) => [String(error), (error as Error).stack]),
  ]);
  expect(seen).toContain("Bad token");
  for (const token of TOKENS) expect(seen).not.toContain(token);
});

it("refuses a literal AUTH token without writing it anywhere", async () => {
  const error = await deploy({
    ...single,
    TransitEncryptionEnabled: true,
    AuthToken: TOKENS[0],
  }).catch((error: Error) => error);
  expect(String(error)).toContain("must come from a credential source");
  const seen = JSON.stringify([
    String(error),
    await fake.runtime.state.values(),
    fake.events,
  ]);
  expect(seen).not.toContain(TOKENS[0]);
  expect(calls()).toEqual([]);
});

it("needs encryption in transit for an AUTH token", async () => {
  await expect(
    deployToken("1", TOKENS[0], { TransitEncryptionEnabled: false }),
  ).rejects.toThrow("needs encryption in transit");
  expect(calls()).toEqual([]);
});
