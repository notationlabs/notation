import { sources } from "@notation/std/resources";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RDSDBCluster } from "src/resources/rds";
import { arnOf, rdsDeploys, refusal } from "./rds-deploy";

// RDSDBInstance's tests cover what both share, such as the password.
vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

let live: Record<string, any> | undefined;
/** What the last call changes, after this many reads. */
let changes: Record<string, any>;
let readsLeft: number;
let refuseDelete: string | undefined;

const rds = rdsDeploys(() => ({
  CreateDBCluster(input) {
    if (live) throw refusal("DBClusterAlreadyExistsFault");
    const {
      Tags = [],
      VpcSecurityGroupIds = [],
      DBSubnetGroupName,
      DBClusterParameterGroupName,
      ...settings
    } = input;
    live = {
      BackupRetentionPeriod: 1,
      ...settings,
      Status: "creating",
      DBClusterArn: arnOf("cluster", input.DBClusterIdentifier),
      DbClusterResourceId: "cluster-ABC",
      DBSubnetGroup: DBSubnetGroupName,
      DBClusterParameterGroup: DBClusterParameterGroupName,
      // RDS doesn't return this type.
      StorageType:
        input.StorageType === "aurora" ? undefined : input.StorageType,
      VpcSecurityGroups: VpcSecurityGroupIds.map(
        (VpcSecurityGroupId: string) => ({ VpcSecurityGroupId }),
      ),
      Endpoint: "shop.cluster-abc.us-west-2.rds.amazonaws.com",
      ReaderEndpoint: "shop.cluster-ro-abc.us-west-2.rds.amazonaws.com",
      DBClusterMembers: [],
      TagList: Tags,
    };
    readsLeft = 2;
    changes = { Status: "available" };
  },
  DescribeDBClusters() {
    if (!live) throw refusal("DBClusterNotFoundFault", 404);
    if (readsLeft-- === 0) Object.assign(live, changes);
    if (live.Status === "gone") {
      live = undefined;
      throw refusal("DBClusterNotFoundFault", 404);
    }
    return { DBClusters: [live] };
  },
  ModifyDBCluster(input) {
    readsLeft = 2;
    changes = { ...input };
  },
  EnableHttpEndpoint: () => void (live!.HttpEndpointEnabled = true),
  DisableHttpEndpoint: () => void (live!.HttpEndpointEnabled = false),
  DeleteDBCluster() {
    if (refuseDelete) throw refusal(refuseDelete);
    live!.Status = "deleting";
    readsLeft = 2;
    changes = { Status: "gone" };
  },
}));

beforeEach(() => {
  live = undefined;
  changes = {};
  readsLeft = -1;
  refuseDelete = undefined;
});

type Config = NonNullable<
  ConstructorParameters<typeof RDSDBCluster>[1]
>["config"];

const aurora = {
  DBClusterIdentifier: "shop",
  Engine: "aurora-mysql",
  MasterUsername: "shop",
  ManageMasterUserPassword: true,
  DeletionProtection: false,
  FinalDBSnapshotIdentifier: "shop-final",
} as const;
const multiAZ = {
  ...aurora,
  Engine: "postgres",
  DBClusterInstanceClass: "db.m6gd.large",
  StorageType: "io1",
  AllocatedStorage: 100,
  Iops: 1000,
} as const;

const declare = (config: object) => () => {
  new RDSDBCluster("db", { config: { ...aurora, ...config } as Config });
};
const deploy = (config: object = {}) => rds.deploy(declare(config));
const lastInput = () => rds.writes.at(-1)![1];

it("creates an Aurora cluster and then changes nothing", async () => {
  const config = {
    EngineVersion: "8.0.mysql_aurora.3.08.0",
    StorageType: "aurora",
    ServerlessV2ScalingConfiguration: { MinCapacity: 0.5, MaxCapacity: 4 },
    DBSubnetGroupName: "shop",
  };
  await deploy(config);
  expect(rds.writes).toEqual([
    [
      "CreateDBCluster",
      {
        DBClusterIdentifier: "shop",
        Engine: "aurora-mysql",
        MasterUsername: "shop",
        ManageMasterUserPassword: true,
        DeletionProtection: false,
        ...config,
      },
    ],
  ]);
  live!.MasterUserSecret = { SecretArn: "arn:aws:secretsmanager:secret" };
  live!.EngineVersion = "8.0.mysql_aurora.3.10.1";
  rds.writes = [];
  await deploy(config);
  expect(rds.writes).toEqual([]);
});

it("creates a Multi-AZ cluster without a public address", async () => {
  await deploy(multiAZ);
  expect(lastInput()).toMatchObject({
    PubliclyAccessible: false,
    DBClusterInstanceClass: "db.m6gd.large",
    AllocatedStorage: 100,
  });
  live!.MasterUserSecret = { SecretArn: "arn:aws:secretsmanager:secret" };
  await deploy({ ...multiAZ, AllocatedStorage: 200 });
  expect(lastInput()).toEqual({
    DBClusterIdentifier: "shop",
    AllocatedStorage: 200,
    Iops: 1000,
    ApplyImmediately: true,
  });
  rds.writes = [];
  await expect(
    deploy({ ...multiAZ, AllocatedStorage: 200, Port: 5433 }),
  ).rejects.toThrow("only change Port of an Aurora cluster");
  await expect(deploy(multiAZ)).rejects.toThrow("can't reduce");
  expect(rds.writes).toEqual([]);
});

it("turns the Data API on and off, and upgrades the major version", async () => {
  await deploy();
  live!.MasterUserSecret = { SecretArn: "arn:aws:secretsmanager:secret" };
  const input = { ResourceArn: arnOf("cluster", "shop") };
  rds.writes = [];
  await deploy({ EnableHttpEndpoint: true });
  await deploy({ EnableHttpEndpoint: false });
  expect(rds.writes).toEqual([
    ["EnableHttpEndpoint", input],
    ["DisableHttpEndpoint", input],
  ]);

  const upgrade = {
    EngineVersion: "8.4.mysql_aurora.4.01.0",
    AllowMajorVersionUpgrade: true,
    DBInstanceParameterGroupName: "shop-84",
  };
  await deploy({ EnableHttpEndpoint: false, ...upgrade });
  expect(lastInput()).toEqual({
    DBClusterIdentifier: "shop",
    ...upgrade,
    ApplyImmediately: true,
  });
});

it("keeps the password out of the state", async () => {
  vi.stubEnv("DB_PASSWORD", "correct-horse-battery");
  await rds.deploy(() => {
    const password = new sources.Env("password", {
      config: { key: "DB_PASSWORD", version: "1" },
    });
    new RDSDBCluster("db", {
      config: {
        ...aurora,
        ManageMasterUserPassword: undefined,
        MasterUserPassword: password.credentials.value,
      },
    });
  });
  expect(lastInput()).toMatchObject({
    MasterUserPassword: "correct-horse-battery",
  });
  expect(JSON.stringify([await rds.records(), rds.events])).not.toContain(
    "correct-horse",
  );
  await expect(
    deploy({ ManageMasterUserPassword: undefined, MasterUserPassword: "x" }),
  ).rejects.toThrow("must be a credential");
});

it("doesn't take over, change or delete a cluster that has the name", async () => {
  live = { DBClusterIdentifier: "shop", Status: "available" };
  await expect(deploy()).rejects.toThrow("already exists");
  await rds.destroy();
  expect(rds.writes).toEqual([]);
});

it("refuses a change whose wait for the window RDS doesn't show", async () => {
  const later = { ApplyImmediately: false };
  await deploy({ ...later, DBSubnetGroupName: "shop" });
  live!.MasterUserSecret = { SecretArn: "arn:aws:secretsmanager:secret" };
  rds.writes = [];
  await expect(
    deploy({ ...later, DBSubnetGroupName: "web", EnableHttpEndpoint: true }),
  ).rejects.toThrow("a change of DBSubnetGroupName waits");
  await expect(
    deploy({ ...later, DBSubnetGroupName: "shop", NetworkType: "DUAL" }),
  ).rejects.toThrow("Set ApplyImmediately to true");
  expect(rds.writes).toEqual([]);

  // RDS shows that this change waits.
  await deploy({
    ...later,
    DBSubnetGroupName: "shop",
    BackupRetentionPeriod: 7,
  });
  expect(rds.calls()).toEqual(["ModifyDBCluster"]);
});

it("refuses a new class of a Multi-AZ cluster in the window", async () => {
  const later = { ...multiAZ, ApplyImmediately: false };
  await deploy(later);
  live!.MasterUserSecret = { SecretArn: "arn:aws:secretsmanager:secret" };
  rds.writes = [];
  const larger = { DBClusterInstanceClass: "db.m6gd.xlarge" };
  await expect(deploy({ ...later, ...larger })).rejects.toThrow(
    "a change of DBClusterInstanceClass waits",
  );
  expect(rds.writes).toEqual([]);
  await deploy({ ...multiAZ, ...larger });
  expect(lastInput()).toEqual({
    DBClusterIdentifier: "shop",
    ...larger,
    ApplyImmediately: true,
  });
});

describe("a delete", () => {
  beforeEach(async () => {
    await deploy();
    rds.writes = [];
  });

  it("takes the final snapshot, and waits until the cluster is gone", async () => {
    await rds.destroy();
    expect(rds.writes).toEqual([
      [
        "DeleteDBCluster",
        {
          DBClusterIdentifier: "shop",
          SkipFinalSnapshot: false,
          FinalDBSnapshotIdentifier: "shop-final",
        },
      ],
    ]);
    expect(live).toBeUndefined();
  });

  it.each([
    [{ DeletionProtection: true }, "has deletion protection"],
    [{ DbClusterResourceId: "cluster-X" }, "isn't the one"],
    [{ GlobalClusterIdentifier: "world" }, "part of the global database world"],
    [
      { DBClusterMembers: [{ DBInstanceIdentifier: "shop-1" }] },
      "still has the instances shop-1",
    ],
  ])("is refused when RDS has %j", async (change, message) => {
    Object.assign(live!, change);
    await expect(rds.destroy()).rejects.toThrow(message);
    expect(rds.writes).toEqual([]);
  });

  it("is refused for a cluster that was created again, also after an update", async () => {
    const skips = {
      FinalDBSnapshotIdentifier: undefined,
      SkipFinalSnapshot: true,
    };
    live!.MasterUserSecret = { SecretArn: "arn:aws:secretsmanager:secret" };
    await deploy(skips);
    live!.DbClusterResourceId = "cluster-X";
    for (const change of [
      { BackupRetentionPeriod: 8 },
      { BackupRetentionPeriod: 8 },
      { EnableHttpEndpoint: true },
      { Tags: { team: "shop" } },
    ]) {
      await expect(deploy({ ...skips, ...change })).rejects.toThrow(
        "isn't the one",
      );
    }
    await expect(rds.destroy()).rejects.toThrow("isn't the one");
    expect(rds.writes).toEqual([]);
  });

  it("keeps the cluster when the snapshot already exists", async () => {
    refuseDelete = "DBClusterSnapshotAlreadyExistsFault";
    await expect(rds.destroy()).rejects.toThrow(
      "Set FinalDBSnapshotIdentifier to a new name",
    );
    expect(live).toBeDefined();
  });
});

it("refuses to replace a cluster or to add backtracking", async () => {
  await deploy();
  rds.writes = [];
  for (const change of [
    { DBClusterIdentifier: "web" },
    { Engine: "aurora-postgresql" },
    { DatabaseName: "web" },
  ]) {
    await expect(deploy(change)).rejects.toThrow("would lose its data");
  }
  await expect(deploy({ BacktrackWindow: 3600 })).rejects.toThrow(
    "was created with it",
  );
  expect(rds.writes).toEqual([]);
});

it.each<[string, object, string]>([
  [
    "storage of Aurora",
    { AllocatedStorage: 100 },
    "Leave out AllocatedStorage",
  ],
  [
    "a Multi-AZ cluster without storage",
    { ...multiAZ, AllocatedStorage: undefined },
    "needs AllocatedStorage",
  ],
  [
    "Serverless v2 in a Multi-AZ cluster",
    {
      ...multiAZ,
      ServerlessV2ScalingConfiguration: { MinCapacity: 1, MaxCapacity: 2 },
    },
    "Leave out ServerlessV2ScalingConfiguration",
  ],
  [
    "a pause that RDS would drop",
    {
      ServerlessV2ScalingConfiguration: {
        MinCapacity: 1,
        MaxCapacity: 2,
        SecondsUntilAutoPause: 300,
      },
    },
    "needs a MinCapacity of 0",
  ],
  [
    "another storage type",
    { StorageType: "gp3" },
    "can't have the StorageType",
  ],
  [
    "no answer for the data",
    { FinalDBSnapshotIdentifier: undefined },
    "Set either FinalDBSnapshotIdentifier",
  ],
])("refuses %s", async (_name, config, message) => {
  await expect(deploy(config)).rejects.toThrow(message);
  expect(rds.writes).toEqual([]);
});
