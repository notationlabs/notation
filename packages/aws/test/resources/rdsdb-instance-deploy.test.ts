import { sources } from "@notation/std/resources";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RDSDBInstance } from "src/resources/rds";
import { arnOf, rdsDeploys, refusal } from "./rds-deploy";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

const PASSWORD = "correct-horse-battery";
const SECRET = "arn:aws:secretsmanager:us-west-2:123456789012:secret:rds-1";

let live: Record<string, any> | undefined;
/** What ModifyDBInstance changes, after this many reads. */
let changes: Record<string, any>;
let readsLeft: number;
let answer: Record<string, (input: any) => unknown>;

const rds = rdsDeploys(() => ({
  CreateDBInstance(input) {
    answer.create?.(input);
    if (live) throw refusal("DBInstanceAlreadyExistsFault");
    const { Tags = [], VpcSecurityGroupIds = [], ...settings } = input;
    const created: Record<string, any> = {
      BackupRetentionPeriod: 1,
      DeletionProtection: false,
      EngineVersion: "17.5",
      ...settings,
      DBInstanceStatus: "creating",
      DBInstanceArn: arnOf("db", input.DBInstanceIdentifier),
      DbiResourceId: "db-ABC",
      VpcSecurityGroups: [...VpcSecurityGroupIds]
        .reverse()
        .map((VpcSecurityGroupId) => ({
          VpcSecurityGroupId,
          Status: "active",
        })),
      MasterUserSecret: input.ManageMasterUserPassword && { SecretArn: SECRET },
      TagList: Tags,
    };
    delete created.MasterUserPassword;
    live = created;
    readsLeft = 2;
    changes = {
      DBInstanceStatus: "available",
      Endpoint: {
        Address: "shop.abc.us-west-2.rds.amazonaws.com",
        Port: input.Port ?? 5432,
        HostedZoneId: "Z1",
      },
    };
  },
  DescribeDBInstances() {
    if (!live) throw refusal("DBInstanceNotFoundFault", 404);
    if (readsLeft-- === 0) Object.assign(live, changes);
    if (live.DBInstanceStatus === "gone") {
      live = undefined;
      throw refusal("DBInstanceNotFoundFault", 404);
    }
    return { DBInstances: [live] };
  },
  ModifyDBInstance(input) {
    if (answer.modify) return answer.modify(input);
    const { MasterUserPassword, ManageMasterUserPassword, ...settings } = input;
    // The status is still `available` when the call returns.
    readsLeft = 2;
    changes = { ...settings, PendingModifiedValues: {} };
    if (input.DBPortNumber) {
      changes.Endpoint = { ...live!.Endpoint, Port: input.DBPortNumber };
    }
    if (input.CloudwatchLogsExportConfiguration) {
      changes.EnabledCloudwatchLogsExports =
        input.CloudwatchLogsExportConfiguration.EnableLogTypes;
    }
    if (MasterUserPassword) {
      live!.PendingModifiedValues = { MasterUserPassword: "****" };
    }
    if (ManageMasterUserPassword !== undefined) {
      changes.MasterUserSecret = ManageMasterUserPassword
        ? { SecretArn: SECRET }
        : undefined;
    }
  },
  DeleteDBInstance(input) {
    answer.delete?.(input);
    live!.DBInstanceStatus = "deleting";
    readsLeft = 2;
    changes = { DBInstanceStatus: "gone" };
  },
}));

beforeEach(() => {
  live = undefined;
  changes = {};
  readsLeft = -1;
  answer = {};
  vi.stubEnv("DB_PASSWORD", PASSWORD);
});

type Config = NonNullable<
  ConstructorParameters<typeof RDSDBInstance>[1]
>["config"];

const base = {
  DBInstanceIdentifier: "shop",
  DBInstanceClass: "db.t4g.micro",
  Engine: "postgres",
  MasterUsername: "shop",
  AllocatedStorage: 20,
  DeletionProtection: false,
  FinalDBSnapshotIdentifier: "shop-final",
} as const;

const declare =
  (config: Partial<Config> = {}, version = "1") =>
  () => {
    const password = new sources.Env("password", {
      config: { key: "DB_PASSWORD", version },
    });
    new RDSDBInstance("db", {
      config: {
        ...base,
        ...("ManageMasterUserPassword" in config ||
        "DBClusterIdentifier" in config
          ? {}
          : { MasterUserPassword: password.credentials.value }),
        ...config,
      } as Config,
    });
  };
const deploy = (config?: Partial<Config>, version?: string) =>
  rds.deploy(declare(config, version));
const managed = { ManageMasterUserPassword: true };
const member: Partial<Config> = {
  Engine: "aurora-postgresql",
  DBClusterIdentifier: "shop-cluster",
  MasterUsername: undefined,
  AllocatedStorage: undefined,
  DeletionProtection: undefined,
  FinalDBSnapshotIdentifier: undefined,
};
const lastInput = () => rds.writes.at(-1)![1];

/** Everything that deploy keeps or shows. */
const kept = async () =>
  JSON.stringify([await rds.records(), rds.events], (_key, value) =>
    value instanceof Error
      ? { message: value.message, cause: value.cause, stack: value.stack }
      : value,
  );

it("creates a database, waits for it and then changes nothing", async () => {
  const config = {
    Port: 5433,
    VpcSecurityGroupIds: ["sg-1", "sg-2"],
    EngineVersion: "17",
    Tags: { team: "shop" },
  };
  await deploy(config);
  // None of the settings that only Notation knows, and not a public address,
  // which is AWS's default in some VPCs.
  expect(rds.writes).toEqual([
    [
      "CreateDBInstance",
      {
        DBInstanceIdentifier: "shop",
        DBInstanceClass: "db.t4g.micro",
        Engine: "postgres",
        EngineVersion: "17",
        MasterUsername: "shop",
        MasterUserPassword: PASSWORD,
        AllocatedStorage: 20,
        Port: 5433,
        VpcSecurityGroupIds: ["sg-1", "sg-2"],
        PubliclyAccessible: false,
        DeletionProtection: false,
        Tags: [{ Key: "team", Value: "shop" }],
      },
    ],
  ]);
  expect(
    (await rds.records()).find(({ id }) => id.endsWith("db"))?.output,
  ).toMatchObject({
    DbiResourceId: "db-ABC",
    Endpoint: { Address: "shop.abc.us-west-2.rds.amazonaws.com", Port: 5433 },
  });

  // RDS upgraded the minor version, and made the storage larger.
  Object.assign(live!, { EngineVersion: "17.6", AllocatedStorage: 40 });
  rds.writes = [];
  await deploy(config);
  await deploy({ ...config, EngineVersion: "17.5", AllocatedStorage: 30 });
  expect(rds.writes).toEqual([]);
});

describe("the master password", () => {
  it("isn't in the state, the events or a plan", async () => {
    const plan = await rds.plan(declare());
    await deploy();
    vi.stubEnv("DB_PASSWORD", `${PASSWORD}-2`);
    await deploy({}, "2");
    expect(lastInput()).toEqual({
      DBInstanceIdentifier: "shop",
      MasterUserPassword: `${PASSWORD}-2`,
      ApplyImmediately: true,
    });
    expect(JSON.stringify(plan)).not.toContain(PASSWORD);
    expect(JSON.stringify(await rds.plan(declare({}, "3")))).not.toContain(
      PASSWORD,
    );
    expect(await kept()).not.toContain(PASSWORD);
  });

  it("isn't in an error that repeats the request", async () => {
    answer.create = ({ MasterUserPassword }) => {
      throw refusal(
        "InvalidParameterValue",
        400,
        `The password ${MasterUserPassword} is too short.`,
      );
    };
    const error: Error = await deploy().catch((error) => error);
    expect(error.message).toContain("is too short");
    expect(`${error.message}${error.stack}`).not.toContain(PASSWORD);
    expect(await kept()).not.toContain(PASSWORD);
  });

  it("is refused as plain text", async () => {
    const error: Error = await deploy({ MasterUserPassword: PASSWORD }).catch(
      (error) => error,
    );
    expect(error.message).toContain("must be a credential");
    expect(error.message).not.toContain(PASSWORD);
    expect(await kept()).not.toContain(PASSWORD);
    expect(rds.writes).toEqual([]);
  });

  it("can move to Secrets Manager and back", async () => {
    await deploy();
    await deploy({ ...managed, MasterUserSecretKmsKeyId: "alias/rds" });
    expect(lastInput()).toEqual({
      DBInstanceIdentifier: "shop",
      ManageMasterUserPassword: true,
      MasterUserSecretKmsKeyId: "alias/rds",
      ApplyImmediately: true,
    });
    const record = (await rds.records()).find(({ id }) => id.endsWith("db"));
    expect(record?.output).toMatchObject({ MasterUserSecretArn: SECRET });
    rds.writes = [];
    await expect(
      deploy({ ...managed, MasterUserSecretKmsKeyId: "alias/other" }),
    ).rejects.toThrow("can't change MasterUserSecretKmsKeyId");
    expect(rds.writes).toEqual([]);

    await deploy();
    expect(lastInput()).toEqual({
      DBInstanceIdentifier: "shop",
      ManageMasterUserPassword: false,
      MasterUserPassword: PASSWORD,
      ApplyImmediately: true,
    });
  });
});

describe("an update", () => {
  it("sends only what changed, once, and waits until it is live", async () => {
    await deploy({ MonitoringInterval: 0 });
    rds.writes = [];
    const MonitoringRoleArn = "arn:aws:iam::123456789012:role/monitoring";
    await deploy({
      DBInstanceClass: "db.t4g.small",
      MonitoringInterval: 60,
      MonitoringRoleArn,
      Port: 5440,
      EnableCloudwatchLogsExports: ["postgresql"],
      Tags: { team: "shop" },
    });
    expect(rds.writes).toEqual([
      [
        "ModifyDBInstance",
        {
          DBInstanceIdentifier: "shop",
          DBInstanceClass: "db.t4g.small",
          MonitoringInterval: 60,
          MonitoringRoleArn,
          DBPortNumber: 5440,
          CloudwatchLogsExportConfiguration: {
            EnableLogTypes: ["postgresql"],
            DisableLogTypes: [],
          },
          ApplyImmediately: true,
        },
      ],
      [
        "AddTagsToResource",
        {
          ResourceName: arnOf("db", "shop"),
          Tags: [{ Key: "team", Value: "shop" }],
        },
      ],
    ]);
  });

  it("fails when RDS gives up an upgrade", async () => {
    await deploy({ EngineVersion: "17.5" });
    rds.writes = [];
    answer.modify = () => {};
    const upgrade = { EngineVersion: "18.1", AllowMajorVersionUpgrade: true };
    await expect(deploy(upgrade)).rejects.toThrow(
      "RDS accepted the change of EngineVersion, but the DB instance still doesn't have it",
    );
    expect(rds.writes).toEqual([
      [
        "ModifyDBInstance",
        {
          DBInstanceIdentifier: "shop",
          ...upgrade,
          ApplyImmediately: true,
        },
      ],
    ]);
  });

  it("doesn't wait for a change that waits for the maintenance window", async () => {
    await deploy({ ApplyImmediately: false });
    answer.modify = ({ DBInstanceClass }) => {
      live!.PendingModifiedValues = { DBInstanceClass };
    };
    const config = { ApplyImmediately: false, DBInstanceClass: "db.t4g.small" };
    await deploy(config);
    expect(lastInput()).toMatchObject({ ApplyImmediately: false });
    rds.writes = [];
    await deploy(config);
    expect(rds.writes).toEqual([]);
    // The window isn't wanted anymore.
    answer.modify = undefined!;
    await deploy({ DBInstanceClass: "db.t4g.small" });
    await deploy({ DBInstanceClass: "db.t4g.small" });
    expect(live!.DBInstanceClass).toBe("db.t4g.small");
  });

  it("refuses a change whose wait for the window RDS doesn't show", async () => {
    const later = { ApplyImmediately: false, DBSubnetGroupName: "shop" };
    await deploy(later);
    Object.assign(live!, {
      NetworkType: "IPV4",
      DBSubnetGroup: { DBSubnetGroupName: "shop" },
    });
    rds.writes = [];
    await expect(deploy({ ...later, NetworkType: "DUAL" })).rejects.toThrow(
      "Set ApplyImmediately to true",
    );
    const move = { DBSubnetGroupName: "web", VpcSecurityGroupIds: ["sg-9"] };
    await expect(deploy({ ...later, ...move })).rejects.toThrow(
      "a change of VpcSecurityGroupIds waits",
    );
    expect(rds.writes).toEqual([]);
    await deploy({ ...later, NetworkType: "IPV4" });
    answer.modify = ({ VpcSecurityGroupIds: [VpcSecurityGroupId] }) => {
      live!.VpcSecurityGroups = [{ VpcSecurityGroupId, Status: "active" }];
    };
    await deploy({
      ...later,
      NetworkType: "IPV4",
      VpcSecurityGroupIds: ["sg-3"],
    });
    expect(lastInput()).toMatchObject({ ApplyImmediately: false });
  });

  it("names the subnet group only when it changes", async () => {
    const network = {
      DBSubnetGroupName: "shop",
      VpcSecurityGroupIds: ["sg-1"],
    };
    await deploy(network);
    answer.modify = (input) => {
      if (input.DBSubnetGroupName) {
        live!.DBSubnetGroup = { DBSubnetGroupName: input.DBSubnetGroupName };
      }
      live!.VpcSecurityGroups = input.VpcSecurityGroupIds.map(
        (VpcSecurityGroupId: string) => ({ VpcSecurityGroupId }),
      );
    };
    live!.DBSubnetGroup = { DBSubnetGroupName: "shop" };
    await deploy({ ...network, VpcSecurityGroupIds: ["sg-2"] });
    expect(lastInput()).toEqual({
      DBInstanceIdentifier: "shop",
      VpcSecurityGroupIds: ["sg-2"],
      ApplyImmediately: true,
    });
    // Without its security groups, a move sets the defaults of the new VPC.
    const moved = { DBSubnetGroupName: "web", VpcSecurityGroupIds: ["sg-2"] };
    await deploy(moved);
    expect(lastInput()).toEqual({
      DBInstanceIdentifier: "shop",
      ...moved,
      ApplyImmediately: true,
    });
  });

  it("sends the IOPS that RDS needs with more storage", async () => {
    const io = { StorageType: "io1", Iops: 3000 } as const;
    await deploy({ ...io, AllocatedStorage: 100 });
    await deploy({ ...io, AllocatedStorage: 200 });
    expect(lastInput()).toEqual({
      DBInstanceIdentifier: "shop",
      AllocatedStorage: 200,
      Iops: 3000,
      ApplyImmediately: true,
    });
    // RDS grew the storage, and it can't shrink.
    live!.AllocatedStorage = 300;
    await deploy({ ...io, Iops: 4000, AllocatedStorage: 200 });
    expect(lastInput()).toEqual({
      DBInstanceIdentifier: "shop",
      AllocatedStorage: 300,
      Iops: 4000,
      ApplyImmediately: true,
    });
  });
});

it("doesn't take over, change or delete a database that has the name", async () => {
  live = { DBInstanceIdentifier: "shop", DBInstanceStatus: "available" };
  await expect(deploy()).rejects.toThrow("already exists");
  await rds.destroy();
  expect(rds.writes).toEqual([]);
});

it("doesn't take over or delete a database after a create without an answer", async () => {
  answer.create = () => {
    answer.create = undefined!;
    live = {
      DBInstanceIdentifier: "shop",
      DBInstanceStatus: "available",
      DbiResourceId: "db-ABC",
    };
    throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
  };
  await expect(deploy()).rejects.toThrow();
  await expect(deploy()).rejects.toThrow("already exists");
  await rds.destroy().catch(() => {});
  expect(rds.calls()).toEqual(["CreateDBInstance"]);
  expect(live).toBeDefined();
});

describe("a change that would lose data is refused:", () => {
  it.each<[string, Partial<Config>, string]>([
    ["a new name", { DBInstanceIdentifier: "web" }, "would lose its data"],
    ["another engine", { Engine: "mysql" }, "would lose its data"],
    ["encryption", { StorageEncrypted: true }, "would lose its data"],
    ["another first database", { DBName: "web" }, "would lose its data"],
    ["less storage", { AllocatedStorage: 10 }, "can't reduce AllocatedStorage"],
    [
      "no automated backups",
      { BackupRetentionPeriod: 0 },
      "deletes all automated backups",
    ],
    [
      "no more value for the retention",
      { BackupRetentionPeriod: undefined },
      "would keep the value of BackupRetentionPeriod",
    ],
  ])("%s", async (_name, change, message) => {
    const config = { AllocatedStorage: 20, BackupRetentionPeriod: 7 };
    await deploy(config);
    rds.writes = [];
    await expect(rds.plan(declare({ ...config, ...change }))).rejects.toThrow(
      message,
    );
    await expect(deploy({ ...config, ...change })).rejects.toThrow(message);
    expect(rds.writes).toEqual([]);
  });

  it("removing a protected database from the code", async () => {
    await deploy({ DeletionProtection: true });
    rds.writes = [];
    await expect(rds.deploy(() => {})).rejects.toThrow(
      "Set it to false and deploy",
    );
    await expect(rds.destroy()).rejects.toThrow("has deletion protection");
    expect(rds.writes).toEqual([]);
  });
});

describe("a delete", () => {
  it("says what it loses", () => {
    const deletes = RDSDBInstance.deletes as (params: object) => unknown;
    expect(deletes(base)).toBe(
      "data (after the final snapshot shop-final) and automated backups",
    );
    expect(
      deletes({ SkipFinalSnapshot: true, DeleteAutomatedBackups: false }),
    ).toBe("data (without a final snapshot)");
    expect(deletes(member)).toBe(false);
  });

  it("takes the final snapshot, and waits until the database is gone", async () => {
    await deploy();
    rds.writes = [];
    await rds.destroy();
    expect(rds.writes).toEqual([
      [
        "DeleteDBInstance",
        {
          DBInstanceIdentifier: "shop",
          SkipFinalSnapshot: false,
          FinalDBSnapshotIdentifier: "shop-final",
        },
      ],
    ]);
    expect(live).toBeUndefined();
  });

  it("skips the snapshot only when config says so", async () => {
    await deploy({
      FinalDBSnapshotIdentifier: undefined,
      SkipFinalSnapshot: true,
      DeleteAutomatedBackups: false,
    });
    await rds.destroy();
    expect(lastInput()).toEqual({
      DBInstanceIdentifier: "shop",
      SkipFinalSnapshot: true,
      DeleteAutomatedBackups: false,
    });
  });

  it("keeps the database when the snapshot already exists", async () => {
    await deploy();
    answer.delete = () => {
      throw refusal("DBSnapshotAlreadyExistsFault");
    };
    await expect(rds.destroy()).rejects.toThrow(
      "Set FinalDBSnapshotIdentifier to a new name",
    );
    expect(live).toBeDefined();
  });

  it("keeps a database that someone protected or created again", async () => {
    await deploy();
    rds.writes = [];
    live!.DeletionProtection = true;
    await expect(rds.destroy()).rejects.toThrow("has deletion protection");
    Object.assign(live!, { DeletionProtection: false, DbiResourceId: "db-X" });
    await expect(rds.destroy()).rejects.toThrow("isn't the one");
    expect(rds.writes).toEqual([]);
  });

  it("keeps a database that was created again, also after an update", async () => {
    const config = {
      FinalDBSnapshotIdentifier: undefined,
      SkipFinalSnapshot: true,
      BackupRetentionPeriod: 7,
    };
    await deploy(config);
    Object.assign(live!, { DbiResourceId: "db-X", BackupRetentionPeriod: 9 });
    rds.writes = [];
    const changes = [
      {}, // This update is only for drift.
      { BackupRetentionPeriod: 8 },
      { BackupRetentionPeriod: 8 },
      { Tags: { team: "shop" } },
      { DeleteAutomatedBackups: false },
    ];
    for (const change of changes) {
      await expect(deploy({ ...config, ...change })).rejects.toThrow(
        "isn't the one",
      );
    }
    await expect(rds.destroy()).rejects.toThrow("isn't the one");
    expect(rds.writes).toEqual([]);
  });

  it("says how to delete an instance that failed", async () => {
    await deploy();
    live!.DBInstanceStatus = "failed";
    answer.delete = () => {
      throw refusal("InvalidDBInstanceStateFault");
    };
    await expect(rds.destroy()).rejects.toThrow("delete the instance in RDS");
    expect(live).toBeDefined();
  });

  it("waits for a change that is running", async () => {
    await deploy();
    live!.DBInstanceStatus = "modifying";
    readsLeft = 3;
    changes = { DBInstanceStatus: "available" };
    await rds.destroy();
    expect(live).toBeUndefined();
  });
});

it("manages an instance of an Aurora cluster, which keeps the data", async () => {
  await deploy(member);
  expect(lastInput()).toEqual({
    DBInstanceIdentifier: "shop",
    DBInstanceClass: "db.t4g.micro",
    Engine: "aurora-postgresql",
    DBClusterIdentifier: "shop-cluster",
    PubliclyAccessible: false,
  });
  await rds.destroy();
  expect(lastInput()).toEqual({
    DBInstanceIdentifier: "shop",
    SkipFinalSnapshot: true,
  });
});

it.each<[string, Partial<Config>, string]>([
  [
    "no answer for the data",
    { FinalDBSnapshotIdentifier: undefined },
    "Set either FinalDBSnapshotIdentifier",
  ],
  [
    "both answers for the data",
    { SkipFinalSnapshot: true },
    "Set either FinalDBSnapshotIdentifier",
  ],
  [
    "no answer for the protection",
    { DeletionProtection: undefined },
    "Set DeletionProtection",
  ],
  [
    "no password",
    { MasterUserPassword: undefined },
    "Set either ManageMasterUserPassword",
  ],
  ["no storage", { AllocatedStorage: undefined }, "needs AllocatedStorage"],
  [
    "Aurora without a cluster",
    { Engine: "aurora-mysql" },
    "needs DBClusterIdentifier",
  ],
  [
    "a cluster's setting",
    { ...member, BackupRetentionPeriod: 7 },
    "Leave out BackupRetentionPeriod",
  ],
  [
    "a key without encryption",
    { KmsKeyId: "alias/db" },
    "needs StorageEncrypted",
  ],
  [
    "monitoring without a role",
    { MonitoringInterval: 60 },
    "needs MonitoringRoleArn",
  ],
  ["an uppercase name", { DBInstanceIdentifier: "Shop" }, "lowercase"],
])("refuses %s", async (_name, config, message) => {
  await expect(deploy(config)).rejects.toThrow(message);
  expect(rds.writes).toEqual([]);
});
