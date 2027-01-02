import { afterEach, beforeEach, expect, it } from "vitest";
import { ElastiCacheCacheCluster } from "src/resources/elasticache";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const CacheClusterId = "shop";
const ARN = "arn:aws:elasticache:us-west-2:123456789012:cluster:shop";

type Live = Record<string, any> & { nodes: string[]; tags: any[] };
let cluster: Live | undefined;
/** The states that the next reads return before `available`. */
let states: string[];
/** The changes that wait for the maintenance window. */
let pending: Record<string, unknown>;
/** Whether ElastiCache keeps the cluster after a delete. */
let keeps: boolean;
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const live = () => {
  if (!cluster) throw awsError("CacheClusterNotFoundFault", "", 404);
  return cluster;
};
const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};

beforeEach(() => {
  cluster = undefined;
  states = [];
  pending = {};
  keeps = false;
  failures = {};
  fake = fakeDeploys(
    sdkClient("elasticache", "ElastiCacheClient"),
    [ElastiCacheCacheCluster],
    {
      CreateCacheCluster({ Tags = [], NumCacheNodes, ...settings }) {
        cluster = {
          ...settings,
          // ElastiCache returns the whole version.
          EngineVersion: `${settings.EngineVersion ?? "1.6"}.22`,
          nodes: Array.from({ length: NumCacheNodes }, (_, i) => `000${i + 1}`),
          tags: Tags,
        };
        states = ["creating", "creating"];
        failing("CreateCacheCluster");
      },
      DescribeCacheClusters() {
        const { nodes, tags: _, deleting, ...settings } = live();
        const CacheClusterStatus = states.shift() ?? "available";
        if (deleting && CacheClusterStatus === "available") {
          cluster = undefined;
          live();
        }
        return {
          CacheClusters: [
            {
              ...settings,
              ARN,
              CacheClusterStatus,
              NumCacheNodes: nodes.length,
              CacheNodes: nodes.map((CacheNodeId) => ({
                CacheNodeId,
                Endpoint: { Address: `${CacheNodeId}.shop`, Port: 11211 },
              })),
              PendingModifiedValues: pending,
            },
          ],
        };
      },
      ModifyCacheCluster({
        CacheClusterId: _id,
        ApplyImmediately,
        NumCacheNodes,
        CacheNodeIdsToRemove = [],
        ...settings
      }) {
        failing("ModifyCacheCluster");
        expect(ApplyImmediately).toBe(true);
        const target = live();
        Object.assign(target, settings);
        target.nodes = target.nodes.filter(
          (id) => !CacheNodeIdsToRemove.includes(id),
        );
        while (NumCacheNodes > target.nodes.length) {
          target.nodes.push(`000${target.nodes.length + 1}`);
        }
        states = ["modifying", "modifying"];
      },
      ListTagsForResource: () => ({ TagList: live().tags }),
      DeleteCacheCluster() {
        failing("DeleteCacheCluster");
        live().deleting = !keeps;
        states = ["available", "deleting", "deleting"];
      },
    },
  );
});

afterEach(() => fake.restore());

type Config = ConstructorParameters<typeof ElastiCacheCacheCluster>[1] extends
  { config?: infer C } | undefined
  ? NonNullable<C>
  : never;
const memcached = {
  CacheClusterId,
  Engine: "memcached",
  EngineVersion: "1.6",
  CacheNodeType: "cache.t4g.micro",
  NumCacheNodes: 2,
} as const;
const valkey = {
  CacheClusterId,
  Engine: "valkey",
  CacheNodeType: "cache.t4g.micro",
  NumCacheNodes: 1,
} as const;
const deploy = (config: Config) =>
  fake.deploy(() => {
    new ElastiCacheCacheCluster("cache", { config });
  });

it("adds nodes, and removes the newest ones", async () => {
  await deploy(memcached);
  await deploy(memcached);
  expect(fake.takeWrites().map(([call]) => call)).toEqual([
    "CreateCacheCluster",
  ]);

  await deploy({ ...memcached, NumCacheNodes: 4 });
  await deploy({ ...memcached, NumCacheNodes: 1 });
  const common = { CacheClusterId, ApplyImmediately: true };
  expect(fake.takeWrites()).toEqual([
    ["ModifyCacheCluster", { ...common, NumCacheNodes: 4 }],
    [
      "ModifyCacheCluster",
      {
        ...common,
        NumCacheNodes: 1,
        CacheNodeIdsToRemove: ["0002", "0003", "0004"],
      },
    ],
  ]);
  const [record] = await fake.runtime.state.values();
  expect(record!.output.NodeEndpoints).toEqual([
    { Address: "0001.shop", Port: 11211 },
  ]);
});

it("keeps the nodes that someone else added", async () => {
  await deploy(memcached);
  cluster!.nodes.push("0003");
  await expect(deploy(memcached)).rejects.toThrow("Set NumCacheNodes to 3");
  expect(cluster!.nodes).toHaveLength(3);
  await deploy({ ...memcached, NumCacheNodes: 3 });
  await deploy(memcached);
  expect(cluster!.nodes).toEqual(["0001", "0002"]);
});

it.each([
  ["CacheNodeType", "cache.m7g.large"],
  ["EngineVersion", "1.7"],
])("refuses a new %s of a Memcached cluster", async (name, value) => {
  await deploy(memcached);
  fake.takeWrites();
  await expect(deploy({ ...memcached, [name]: value })).rejects.toThrow(
    "can delete all data",
  );
  // Nor does it repair one that someone changed.
  const before = cluster![name];
  if (name === "CacheNodeType") {
    cluster![name] = value;
    await expect(deploy(memcached)).rejects.toThrow("can delete all data");
    await deploy({ ...memcached, [name]: value });
    cluster![name] = before;
  }
  expect(fake.takeWrites()).toEqual([]);
});

it.each([
  { NumCacheNodes: 1, CacheNodeIdsToRemove: ["0002"] },
  { CacheNodeType: "cache.m7g.large" },
  { EngineVersion: "1.6.30" },
  { ScaleConfig: { ScalePercentage: 50 } },
])("doesn't apply the pending change %o of Memcached", async (change) => {
  await deploy(memcached);
  fake.takeWrites();
  pending = change;
  // Without a request, the change keeps waiting.
  await deploy(memcached);
  for (const edit of [
    { PreferredMaintenanceWindow: "sun:05:00-sun:06:00" },
    { NumCacheNodes: 3 },
  ]) {
    await expect(deploy({ ...memcached, ...edit })).rejects.toThrow(
      `maintenance window (${Object.keys(change).join(", ")})`,
    );
  }
  expect(fake.takeWrites()).toEqual([]);

  // ElastiCache can return an empty list after the change is gone.
  pending = { CacheNodeIdsToRemove: [] };
  await deploy({ ...memcached, AutoMinorVersionUpgrade: true });
  expect(cluster!.AutoMinorVersionUpgrade).toBe(true);
});

it("repairs a setting, and sends only that setting", async () => {
  const config = { ...valkey, SnapshotRetentionLimit: 7 };
  await deploy(config);
  cluster!.SnapshotRetentionLimit = 0;
  fake.takeWrites();
  await deploy(config);
  expect(fake.takeWrites()).toEqual([
    [
      "ModifyCacheCluster",
      { CacheClusterId, SnapshotRetentionLimit: 7, ApplyImmediately: true },
    ],
  ]);
});

it("waits when the cluster isn't ready for a change", async () => {
  await deploy(valkey);
  failures.ModifyCacheCluster = [
    awsError("InvalidCacheClusterStateFault", "Not available"),
  ];
  await deploy({ ...valkey, AutoMinorVersionUpgrade: true });
  expect(cluster!.AutoMinorVersionUpgrade).toBe(true);

  failures.ModifyCacheCluster = Array.from({ length: 20 }, () =>
    awsError("InvalidCacheClusterStateFault", "Not available"),
  );
  await expect(
    deploy({ ...valkey, AutoMinorVersionUpgrade: false }),
  ).rejects.toThrow("Not available");
});

it.each([
  [{ ...valkey, NumCacheNodes: 2 }, "Use ElastiCacheReplicationGroup"],
  [{ ...memcached, FinalSnapshotIdentifier: "last" }, "can't back up"],
])("refuses a config before the create: %#", async (config, message) => {
  await expect(deploy(config)).rejects.toThrow(message);
  expect(fake.takeWrites()).toEqual([]);
});

it.each([
  [{ Port: 11300 }, "uses Port only"],
  [{ Engine: "redis" as const }, "from redis to valkey"],
  [{ SnapshotWindow: undefined }, "Set SnapshotWindow to the value"],
])("refuses to replace or to hide a setting: %o", async (change, message) => {
  const config = { ...valkey, SnapshotWindow: "03:00-04:00" };
  await deploy(config);
  fake.takeWrites();
  await expect(deploy({ ...config, ...change })).rejects.toThrow(message);
  expect(fake.takeWrites()).toEqual([]);
});

it("ignores a newer version, and refuses an older one", async () => {
  await deploy({ ...valkey, EngineVersion: "8.0" });
  cluster!.EngineVersion = "8.1.2";
  fake.takeWrites();
  await deploy({ ...valkey, EngineVersion: "8.0" });
  await expect(deploy({ ...valkey, EngineVersion: "7.2" })).rejects.toThrow(
    "can't go back",
  );
  expect(fake.takeWrites()).toEqual([]);
});

it("doesn't take over a cluster", async () => {
  cluster = { CacheClusterId, nodes: ["0001"], tags: [] };
  await expect(deploy(valkey)).rejects.toThrow("Refusing to take over");
  await fake.destroy();
  expect(cluster).toBeDefined();
  expect(fake.takeWrites()).toEqual([]);
});

it("takes the last backup, and waits until the cluster is gone", async () => {
  await deploy({ ...valkey, FinalSnapshotIdentifier: "shop-last" });
  fake.takeWrites();
  failures.DeleteCacheCluster = [
    awsError("SnapshotAlreadyExistsFault", "Exists"),
  ];
  await expect(fake.destroy()).rejects.toThrow(
    "another FinalSnapshotIdentifier",
  );
  await fake.destroy();
  expect(cluster).toBeUndefined();
  const call = [
    "DeleteCacheCluster",
    { CacheClusterId, FinalSnapshotIdentifier: "shop-last" },
  ];
  expect(fake.takeWrites()).toEqual([call, call]);
});

it("reports a cluster that ElastiCache didn't delete", async () => {
  await deploy(valkey);
  // The last backup failed, so the cluster stays.
  keeps = true;
  await expect(fake.destroy()).rejects.toThrow("is available again");
  expect(fake.takeWrites().map(([call]) => call)).toEqual([
    "CreateCacheCluster",
    "DeleteCacheCluster",
  ]);
});
