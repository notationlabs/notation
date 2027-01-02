import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryDBCluster } from "src/resources/memorydb";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

const ARN = "arn:aws:memorydb:eu-west-2:123456789012:cluster/shop";

let cluster: Record<string, any> | undefined;
/** The states that the next reads return before `available`. */
let states: string[];
let refused: Error[];
let readError: Error | undefined;
let tags: any[];
let fake: ReturnType<typeof fakeDeploys>;

const live = () => {
  // AWS answers with 400, although its documentation says 404.
  if (!cluster) throw awsError("ClusterNotFoundFault", "", 400);
  return cluster;
};

beforeEach(() => {
  cluster = undefined;
  states = [];
  refused = [];
  readError = undefined;
  fake = fakeDeploys(
    sdkClient("memorydb", "MemoryDBClient"),
    [MemoryDBCluster],
    {
      CreateCluster({ ClusterName, Tags, ...settings }) {
        tags = Tags ?? [];
        cluster = { Name: ClusterName, ARN, ...settings };
        states = ["creating"];
      },
      DescribeClusters() {
        if (readError) throw readError;
        const { NumShards, NumReplicasPerShard = 1, ...rest } = live();
        return {
          Clusters: [
            {
              ...rest,
              Status: states.shift() ?? "available",
              NumberOfShards: NumShards,
              Shards: [{ NumberOfNodes: NumReplicasPerShard + 1 }],
            },
          ],
        };
      },
      // These checks are the ones that AWS made in a live test.
      UpdateCluster({
        ClusterName: _,
        ACLName,
        NodeType,
        ShardConfiguration,
        ReplicaConfiguration,
        ...settings
      }) {
        const error = refused.shift();
        if (error) throw error;
        const target = live();
        const NumShards = ShardConfiguration?.ShardCount;
        const NumReplicasPerShard = ReplicaConfiguration?.ReplicaCount;
        const alone = { ACLName, NodeType, NumShards, NumReplicasPerShard };
        const changes = Object.entries(alone).filter(
          ([, value]) => value != null,
        );
        if (changes.length + (Object.keys(settings).length > 0 ? 1 : 0) > 1) {
          throw awsError(
            "InvalidParameterValueException",
            "Multiple updates requested to the cluster.",
          );
        }
        for (const [name, value] of changes) {
          if (target[name] === value) {
            throw awsError("InvalidParameterValueException", `Same ${name}`);
          }
        }
        Object.assign(target, settings, Object.fromEntries(changes));
        states = changes.length > 0 ? ["updating"] : [];
      },
      DeleteCluster() {
        if (states.length > 0) throw awsError("InvalidClusterStateFault");
        cluster = undefined;
      },
      ListTags: () => ({ TagList: tags }),
    },
  );
});

afterEach(() => fake.restore());

type Config = NonNullable<
  ConstructorParameters<typeof MemoryDBCluster>[1]
>["config"];
const base = {
  ClusterName: "shop",
  NodeType: "db.t4g.small",
  ACLName: "open-access",
  NumShards: 1,
  NumReplicasPerShard: 0,
  Description: "one",
} satisfies Config;
const deploy = (config: Config) =>
  fake.deploy(() => {
    new MemoryDBCluster("cluster", { config });
  });
const updates = () =>
  fake.takeWrites().map(([, { ClusterName: _, ...request }]) => request);

it("sends each kind of change in its own request", async () => {
  await deploy(base);
  fake.takeWrites();
  const config = {
    ...base,
    NodeType: "db.r7g.large",
    ACLName: "team",
    NumShards: 2,
    NumReplicasPerShard: 1,
    Description: "two",
    SnapshotRetentionLimit: 1,
  };
  await deploy(config);
  expect(updates()).toEqual([
    { Description: "two", SnapshotRetentionLimit: 1 },
    { ACLName: "team" },
    { NodeType: "db.r7g.large" },
    { ShardConfiguration: { ShardCount: 2 } },
    { ReplicaConfiguration: { ReplicaCount: 1 } },
  ]);
  await deploy(config);
  expect(updates()).toEqual([]);
});

it("leaves out what didn't change", async () => {
  await deploy(base);
  fake.takeWrites();
  await deploy({ ...base, Description: "two" });
  expect(updates()).toEqual([{ Description: "two" }]);
});

it("sends the parameter group together with a new engine version", async () => {
  const old = {
    ...base,
    Engine: "redis",
    EngineVersion: "6.2",
    ParameterGroupName: "old",
  };
  await deploy(old);
  fake.takeWrites();
  const engine = { EngineVersion: "7.1", ParameterGroupName: "new" };
  await deploy({ ...old, ...engine });
  expect(updates()).toEqual([engine]);
  await deploy({ ...old, ...engine, ParameterGroupName: "newer" });
  expect(updates()).toEqual([{ ParameterGroupName: "newer" }]);
});

it("waits while the cluster is busy", async () => {
  await deploy(base);
  fake.takeWrites();
  const busy = () => awsError("InvalidClusterStateFault", "Busy");
  refused = [busy(), busy()];
  await deploy({ ...base, Description: "two" });
  expect(cluster!.Description).toBe("two");
  refused = Array.from({ length: 20 }, busy);
  await expect(deploy(base)).rejects.toThrow("Busy");
});

it("deletes a cluster after its snapshot is ready", async () => {
  await deploy(base);
  fake.takeWrites();
  states = ["snapshotting", "snapshotting", "snapshotting"];
  await fake.destroy();
  expect(fake.takeWrites().map(([call]) => call)).toEqual(["DeleteCluster"]);
  expect(cluster).toBeUndefined();
});

it("refuses to remove a setting that AWS can't reset", async () => {
  await deploy(base);
  fake.takeWrites();
  const { Description: _, ...config } = base;
  await expect(deploy(config)).rejects.toThrow("how to remove Description");
  expect(updates()).toEqual([]);
});

it("doesn't take a cluster for missing if only the service-linked role is", async () => {
  readError = awsError("ServiceLinkedRoleNotFoundFault", "", 400);
  // The first cluster of an account creates the role.
  const create = deploy(base).catch(() => {});
  await create;
  expect(fake.takeWrites().map(([call]) => call)).toEqual(["CreateCluster"]);
  readError = undefined;
  await deploy(base);
  fake.takeWrites();
  readError = awsError("ServiceLinkedRoleNotFoundFault", "", 400);
  await expect(fake.destroy()).rejects.toThrow();
  readError = undefined;
  await fake.destroy();
  expect(fake.takeWrites().map(([call]) => call)).toEqual(["DeleteCluster"]);
});

it("restores the number of replicas if it changed", async () => {
  await deploy({ ...base, NumReplicasPerShard: 1 });
  fake.takeWrites();
  cluster!.NumReplicasPerShard = 0;
  await deploy({ ...base, NumReplicasPerShard: 1 });
  expect(updates()).toEqual([{ ReplicaConfiguration: { ReplicaCount: 1 } }]);
});
