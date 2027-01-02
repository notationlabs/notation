import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NeptuneDBCluster, NeptuneDBInstance } from "src/resources/neptune";
import { fakeDeploys, refusal } from "./fake-deploy";

// The tests of RDS's databases cover the code that these share with them.
vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

type Live = Record<string, any>;

let fake: ReturnType<typeof fakeDeploys>;
let cluster: Live | undefined;
let instance: Live | undefined;
let tags: { Key: string; Value: string }[];
let refuseDelete: string | undefined;
/** Runs after the given number of reads. */
let later: { reads: number; change: () => void } | undefined;

const after = (reads: number, change: () => void) => {
  later = { reads, change };
};
const passTime = () => {
  if (!later || later.reads-- > 0) return;
  const { change } = later;
  later = undefined;
  change();
};

const answers: Record<string, (input: any) => unknown> = {
  CreateDBCluster(input) {
    if (cluster) throw refusal("DBClusterAlreadyExistsFault");
    const {
      Tags = [],
      VpcSecurityGroupIds = [],
      DBSubnetGroupName,
      DBClusterParameterGroupName,
      EnableIAMDatabaseAuthentication,
      EnableCloudwatchLogsExports,
      StorageType,
      ...settings
    } = input;
    tags = Tags;
    cluster = {
      Port: 8182,
      ...settings,
      Status: "creating",
      DBClusterArn: "arn:aws:rds:us-east-1:123456789012:cluster:graph",
      DbClusterResourceId: "cluster-ABC",
      DBSubnetGroup: DBSubnetGroupName,
      DBClusterParameterGroup: DBClusterParameterGroupName,
      IAMDatabaseAuthenticationEnabled: EnableIAMDatabaseAuthentication,
      EnabledCloudwatchLogsExports: EnableCloudwatchLogsExports,
      StorageType: StorageType === "standard" ? undefined : StorageType,
      VpcSecurityGroups: VpcSecurityGroupIds.map((id: string) => ({
        VpcSecurityGroupId: id,
        Status: "active",
      })),
      Endpoint: "graph.cluster-abc.us-east-1.neptune.amazonaws.com",
      ReaderEndpoint: "graph.cluster-ro-abc.us-east-1.neptune.amazonaws.com",
      DBClusterMembers: [],
    };
    after(2, () => (cluster!.Status = "available"));
  },
  DescribeDBClusters() {
    passTime();
    if (!cluster) throw refusal("DBClusterNotFoundFault", 404);
    return { DBClusters: [cluster] };
  },
  ModifyDBCluster({ CloudwatchLogsExportConfiguration, ...input }) {
    after(2, () =>
      Object.assign(cluster!, input, {
        ...(CloudwatchLogsExportConfiguration && {
          EnabledCloudwatchLogsExports:
            CloudwatchLogsExportConfiguration.EnableLogTypes,
        }),
      }),
    );
  },
  DeleteDBCluster() {
    if (refuseDelete) throw refusal(refuseDelete);
    cluster!.Status = "deleting";
    after(2, () => (cluster = undefined));
  },
  CreateDBInstance(input) {
    if (instance) throw refusal("DBInstanceAlreadyExistsFault");
    const { Tags = [], DBParameterGroupName, ...settings } = input;
    tags = Tags;
    instance = {
      ...settings,
      DBInstanceStatus: "creating",
      DBInstanceArn: "arn:aws:rds:us-east-1:123456789012:db:graph-1",
      DbiResourceId: "db-ABC",
      DBParameterGroups: [{ DBParameterGroupName }],
    };
    after(2, () =>
      Object.assign(instance!, {
        DBInstanceStatus: "available",
        Endpoint: { Address: "graph-1.neptune.amazonaws.com", Port: 8182 },
      }),
    );
  },
  DescribeDBInstances() {
    passTime();
    if (!instance) throw refusal("DBInstanceNotFoundFault", 404);
    return { DBInstances: [instance] };
  },
  ModifyDBInstance({ DBParameterGroupName, ...input }) {
    after(2, () =>
      Object.assign(instance!, input, {
        ...(DBParameterGroupName && {
          DBParameterGroups: [{ DBParameterGroupName }],
        }),
      }),
    );
  },
  DeleteDBInstance() {
    if (refuseDelete) throw refusal(refuseDelete);
    instance!.DBInstanceStatus = "deleting";
    after(2, () => (instance = undefined));
  },
  ListTagsForResource: () => ({ TagList: tags }),
  AddTagsToResource: ({ Tags }) => void (tags = Tags),
  RemoveTagsFromResource: () => void (tags = []),
};

beforeEach(() => {
  cluster = undefined;
  instance = undefined;
  tags = [];
  refuseDelete = undefined;
  later = undefined;
  fake = fakeDeploys("neptune", "NeptuneClient", answers, [
    NeptuneDBCluster,
    NeptuneDBInstance,
  ]);
});
afterEach(() => fake.close());

const lastInput = () => fake.writes.at(-1)![1];

describe("NeptuneDBCluster", () => {
  const base = {
    DBClusterIdentifier: "graph",
    Engine: "neptune",
    DeletionProtection: false,
    FinalDBSnapshotIdentifier: "graph-final",
  } as const;
  const declare =
    (config: object = {}) =>
    () =>
      void new NeptuneDBCluster("graph", { config: { ...base, ...config } });
  const deploy = (config?: object) => fake.deploy(declare(config));

  it("creates a cluster, waits for it, and then changes nothing", async () => {
    const config = {
      EngineVersion: "1.4.5.0",
      StorageType: "standard",
      VpcSecurityGroupIds: ["sg-2", "sg-1"],
      EnableIAMDatabaseAuthentication: true,
      ServerlessV2ScalingConfiguration: { MinCapacity: 1, MaxCapacity: 8 },
      GlobalClusterIdentifier: "world",
      Tags: { team: "graph" },
    };
    await deploy(config);
    expect(fake.writes).toEqual([
      [
        "CreateDBCluster",
        {
          DBClusterIdentifier: "graph",
          Engine: "neptune",
          DeletionProtection: false,
          ...config,
          Tags: [{ Key: "team", Value: "graph" }],
        },
      ],
    ]);
    expect((await fake.record("graph")).output).toMatchObject({
      DbClusterResourceId: "cluster-ABC",
      Endpoint: "graph.cluster-abc.us-east-1.neptune.amazonaws.com",
    });

    // Neptune returns lists in another order, and upgrades patches by itself.
    cluster!.VpcSecurityGroups.reverse();
    cluster!.EngineVersion = "1.4.5.1";
    fake.writes.length = 0;
    await fake.deployWithDrift(declare(config));
    expect(fake.writes).toEqual([]);
  });

  it("changes settings at once, and never sends a new name", async () => {
    await deploy({ EnableCloudwatchLogsExports: ["audit"] });
    await deploy({
      BackupRetentionPeriod: 7,
      EnableCloudwatchLogsExports: ["slowquery"],
    });
    expect(lastInput()).toEqual({
      DBClusterIdentifier: "graph",
      BackupRetentionPeriod: 7,
      CloudwatchLogsExportConfiguration: {
        EnableLogTypes: ["slowquery"],
        DisableLogTypes: ["audit"],
      },
      ApplyImmediately: true,
    });
    expect(cluster!.BackupRetentionPeriod).toBe(7);

    cluster!.BackupRetentionPeriod = 1;
    fake.writes.length = 0;
    await fake.deployWithDrift(
      declare({
        BackupRetentionPeriod: 7,
        EnableCloudwatchLogsExports: ["slowquery"],
      }),
    );
    expect(fake.writes).toEqual([
      [
        "ModifyDBCluster",
        {
          DBClusterIdentifier: "graph",
          BackupRetentionPeriod: 7,
          ApplyImmediately: true,
        },
      ],
    ]);
  });

  it("sends the parameter group of the instances with a major upgrade", async () => {
    await deploy({ EngineVersion: "1.4.5.0" });
    const upgrade = {
      EngineVersion: "2.0.0.0",
      AllowMajorVersionUpgrade: true,
      DBInstanceParameterGroupName: "graph-2",
    };
    await deploy(upgrade);
    expect(lastInput()).toEqual({
      DBClusterIdentifier: "graph",
      ...upgrade,
      ApplyImmediately: true,
    });
    // They only count while the version changes.
    fake.writes.length = 0;
    await deploy({ EngineVersion: "2.0.0.0" });
    expect(fake.writes).toEqual([]);
  });

  it("doesn't take over, change or delete a cluster that has the name", async () => {
    cluster = { DBClusterIdentifier: "graph", Status: "available" };
    await expect(deploy()).rejects.toThrow("already exists");
    await fake.destroy();
    expect(fake.writes).toEqual([]);
  });

  it("refuses to replace a cluster or to stop setting a value", async () => {
    await deploy({ BackupRetentionPeriod: 7, KmsKeyId: "key-1", ...encrypted });
    fake.writes.length = 0;
    const keep = { BackupRetentionPeriod: 7, KmsKeyId: "key-1", ...encrypted };
    for (const change of [
      { DBClusterIdentifier: "web" },
      { DBSubnetGroupName: "web" },
      { KmsKeyId: "key-2" },
      { GlobalClusterIdentifier: "world" },
    ]) {
      await expect(deploy({ ...keep, ...change })).rejects.toThrow(
        "would lose its data",
      );
    }
    await expect(
      deploy({ ...keep, BackupRetentionPeriod: undefined }),
    ).rejects.toThrow("would keep the value of BackupRetentionPeriod");
    expect(fake.writes).toEqual([]);
  });
  const encrypted = { StorageEncrypted: true };

  it.each([
    [{ DeletionProtection: undefined }, "Set DeletionProtection"],
    [{ FinalDBSnapshotIdentifier: undefined }, "Set either FinalDBSnapshot"],
    [{ SkipFinalSnapshot: true }, "Set either FinalDBSnapshot"],
    [{ KmsKeyId: "key-1" }, "KmsKeyId needs StorageEncrypted"],
    [
      { ServerlessV2ScalingConfiguration: { MinCapacity: 8, MaxCapacity: 4 } },
      "MaxCapacity must not be less",
    ],
    [{ DBClusterIdentifier: "Graph" }, "DBClusterIdentifier"],
  ])("refuses %j", async (config, message) => {
    await expect(deploy(config)).rejects.toThrow(message);
    expect(fake.writes).toEqual([]);
  });

  describe("a delete", () => {
    beforeEach(async () => {
      await deploy();
      fake.writes.length = 0;
    });

    it("takes the final snapshot, and waits until the cluster is gone", async () => {
      await fake.destroy();
      expect(fake.writes).toEqual([
        [
          "DeleteDBCluster",
          {
            DBClusterIdentifier: "graph",
            SkipFinalSnapshot: false,
            FinalDBSnapshotIdentifier: "graph-final",
          },
        ],
      ]);
      expect(cluster).toBeUndefined();
    });

    it.each([
      [{ DeletionProtection: true }, "has deletion protection"],
      [{ DbClusterResourceId: "cluster-X" }, "isn't the one"],
      [{ GlobalClusterIdentifier: "world" }, "part of the global database"],
      [
        { DBClusterMembers: [{ DBInstanceIdentifier: "graph-1" }] },
        "still has the instances graph-1",
      ],
    ])("is refused when Neptune has %j", async (change, message) => {
      Object.assign(cluster!, change);
      await expect(fake.destroy()).rejects.toThrow(message);
      expect(fake.writes).toEqual([]);
    });

    it("is refused while the config protects the cluster", async () => {
      await deploy({ DeletionProtection: true });
      fake.writes.length = 0;
      await expect(fake.deploy(() => {})).rejects.toThrow(
        "has DeletionProtection",
      );
      expect(fake.writes).toEqual([]);
    });

    it("keeps the cluster when the snapshot already exists", async () => {
      refuseDelete = "DBClusterSnapshotAlreadyExistsFault";
      await expect(fake.destroy()).rejects.toThrow(
        "Set FinalDBSnapshotIdentifier to a new name",
      );
      expect(cluster).toBeDefined();
    });

    it("isn't possible for a cluster that was created again, also after an update", async () => {
      cluster!.DbClusterResourceId = "cluster-X";
      await expect(deploy({ BackupRetentionPeriod: 7 })).rejects.toThrow(
        "isn't the one",
      );
      await expect(fake.destroy()).rejects.toThrow("isn't the one");
      expect(fake.writes).toEqual([]);
    });
  });
});

describe("NeptuneDBInstance", () => {
  const base = {
    DBInstanceIdentifier: "graph-1",
    DBClusterIdentifier: "graph",
    Engine: "neptune",
    DBInstanceClass: "db.r6g.large",
  } as const;
  const monitoring = {
    MonitoringInterval: 60,
    MonitoringRoleArn: "arn:aws:iam::123456789012:role/monitoring",
  } as const;
  const declare =
    (config: object = {}) =>
    () =>
      void new NeptuneDBInstance("server", { config: { ...base, ...config } });
  const deploy = (config?: object) => fake.deploy(declare(config));

  it("creates a private instance, and then changes nothing", async () => {
    await deploy({ DBParameterGroupName: "graph" });
    expect(fake.writes).toEqual([
      [
        "CreateDBInstance",
        {
          ...base,
          DBParameterGroupName: "graph",
          PubliclyAccessible: false,
        },
      ],
    ]);
    expect((await fake.record("server")).output).toMatchObject({
      Endpoint: { Address: "graph-1.neptune.amazonaws.com", Port: 8182 },
    });
    fake.writes.length = 0;
    await fake.deployWithDrift(declare({ DBParameterGroupName: "graph" }));
    expect(fake.writes).toEqual([]);
  });

  it("makes an instance private again that someone else opened", async () => {
    await deploy();
    instance!.PubliclyAccessible = true;
    await fake.deployWithDrift(declare());
    expect(lastInput()).toEqual({
      DBInstanceIdentifier: "graph-1",
      PubliclyAccessible: false,
      ApplyImmediately: true,
    });
    expect(instance!.PubliclyAccessible).toBe(false);
  });

  it("sends the interval and the role of the monitoring together", async () => {
    await deploy(monitoring);
    await deploy({ ...monitoring, MonitoringInterval: 30 });
    expect(lastInput()).toEqual({
      DBInstanceIdentifier: "graph-1",
      ...monitoring,
      MonitoringInterval: 30,
      ApplyImmediately: true,
    });
    await deploy({ MonitoringInterval: 0 });
    expect(lastInput()).toEqual({
      DBInstanceIdentifier: "graph-1",
      MonitoringInterval: 0,
      ApplyImmediately: true,
    });
  });

  it("refuses to replace an instance, or half of the monitoring", async () => {
    await expect(
      deploy({ ...monitoring, MonitoringRoleArn: undefined }),
    ).rejects.toThrow("MonitoringInterval needs MonitoringRoleArn");
    await expect(
      deploy({ ...monitoring, MonitoringInterval: 0 }),
    ).rejects.toThrow("MonitoringRoleArn needs MonitoringInterval");
    await deploy();
    fake.writes.length = 0;
    for (const change of [
      { DBInstanceIdentifier: "graph-2" },
      { DBClusterIdentifier: "web" },
      { AvailabilityZone: "us-east-1b" },
    ]) {
      await expect(deploy(change)).rejects.toThrow("The data stays");
    }
    expect(fake.writes).toEqual([]);
  });

  it("doesn't take over, change or delete an instance that has the name", async () => {
    instance = { DBInstanceIdentifier: "graph-1" };
    await expect(deploy()).rejects.toThrow("already exists");
    await fake.destroy();
    expect(fake.writes).toEqual([]);
  });

  it("deletes only the instance that deploy created", async () => {
    await deploy();
    fake.writes.length = 0;
    instance!.DbiResourceId = "db-X";
    await expect(fake.destroy()).rejects.toThrow("isn't the one");
    expect(fake.writes).toEqual([]);
    instance!.DbiResourceId = "db-ABC";

    refuseDelete = "InvalidDBInstanceStateFault";
    await expect(fake.destroy()).rejects.toThrow("Neptune deleted nothing");
    refuseDelete = undefined;
    fake.writes.length = 0;
    await fake.destroy();
    expect(fake.writes).toEqual([
      [
        "DeleteDBInstance",
        { DBInstanceIdentifier: "graph-1", SkipFinalSnapshot: true },
      ],
    ]);
    expect(instance).toBeUndefined();
  });
});
