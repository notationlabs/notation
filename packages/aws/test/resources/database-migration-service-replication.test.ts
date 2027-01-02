import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DatabaseMigrationServiceReplicationConfig,
  DatabaseMigrationServiceReplicationInstance,
} from "src/resources/database-migration-service";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Live = Record<string, any>;

let instance: Live | undefined;
let config: Live | undefined;
let tags: Record<string, string>;
/** The statuses that the next reads return. `gone` deletes the instance. */
let statuses: string[];
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const lost = () =>
  Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
const tagsOf = (list: { Key: string; Value: string }[] = []) =>
  Object.fromEntries(list.map(({ Key, Value }) => [Key, Value]));
const INSTANCE = "arn:aws:dms:eu-west-1:1:rep:A";
const CONFIG = "arn:aws:dms:eu-west-1:1:replication-config:B";

beforeEach(() => {
  instance = undefined;
  config = undefined;
  tags = {};
  statuses = [];
  failures = {};
  fake = fakeDeploys(
    sdkClient("database-migration-service", "DatabaseMigrationServiceClient"),
    [
      DatabaseMigrationServiceReplicationConfig,
      DatabaseMigrationServiceReplicationInstance,
    ],
    {
      CreateReplicationInstance({ Tags, VpcSecurityGroupIds, ...settings }) {
        failing("CreateReplicationInstance");
        instance = {
          AllocatedStorage: 50,
          EngineVersion: "3.5.4",
          AutoMinorVersionUpgrade: true,
          PreferredMaintenanceWindow: "sun:03:00-sun:03:30",
          MultiAZ: false,
          ...settings,
          VpcSecurityGroups: (VpcSecurityGroupIds ?? ["sg-default"]).map(
            (VpcSecurityGroupId: string) => ({ VpcSecurityGroupId }),
          ),
          ReplicationInstanceArn: INSTANCE,
          ReplicationInstancePrivateIpAddress: "10.0.0.5",
        };
        tags = tagsOf(Tags);
        statuses = ["creating", "creating"];
        failing("CreateReplicationInstance:reply");
        return { ReplicationInstance: instance };
      },
      DescribeReplicationInstances({ Filters }) {
        expect(Filters).toEqual([
          { Name: "replication-instance-arn", Values: [INSTANCE] },
        ]);
        const status = statuses.shift() ?? "available";
        if (status === "gone") instance = undefined;
        if (!instance) throw awsError("ResourceNotFoundFault");
        const live = { ...instance, ReplicationInstanceStatus: status };
        // The next reads show the change.
        const pending = instance.PendingModifiedValues;
        if (pending && status === "available") {
          Object.assign(instance, pending);
          delete instance.PendingModifiedValues;
        }
        return { ReplicationInstances: [live] };
      },
      ModifyReplicationInstance({
        ReplicationInstanceArn,
        ApplyImmediately,
        AllowMajorVersionUpgrade,
        VpcSecurityGroupIds,
        ...settings
      }) {
        failing("ModifyReplicationInstance");
        expect(ApplyImmediately).toBe(true);
        if (VpcSecurityGroupIds) {
          instance!.VpcSecurityGroups = VpcSecurityGroupIds.map(
            (VpcSecurityGroupId: string) => ({ VpcSecurityGroupId }),
          );
        }
        instance!.PendingModifiedValues = settings;
        statuses = ["available", "modifying", "modifying"];
      },
      DeleteReplicationInstance() {
        failing("DeleteReplicationInstance");
        statuses = ["available", "deleting", "deleting", "gone"];
      },
      CreateReplicationConfig({ Tags, ...settings }) {
        failing("CreateReplicationConfig");
        config = {
          ...settings,
          ReplicationConfigArn: CONFIG,
          ComputeConfig: {
            AvailabilityZone: "eu-west-1a",
            KmsKeyId: "arn:aws:kms:eu-west-1:1:key/a",
            MinCapacityUnits: 1,
            ...settings.ComputeConfig,
          },
        };
        tags = tagsOf(Tags);
        return { ReplicationConfig: config };
      },
      DescribeReplicationConfigs({ Marker }) {
        // The configuration is on the second page.
        if (!Marker) return { ReplicationConfigs: [], Marker: "2" };
        if (statuses.shift() === "gone") config = undefined;
        return { ReplicationConfigs: config ? [config] : [] };
      },
      // Forgets what the request leaves out, which AWS may do.
      ModifyReplicationConfig(settings) {
        failing("ModifyReplicationConfig");
        config = settings;
      },
      DeleteReplicationConfig() {
        failing("DeleteReplicationConfig");
        statuses = ["there", "gone"];
      },
      ListTagsForResource: () => ({
        TagList: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
      }),
      AddTagsToResource({ Tags }) {
        Object.assign(tags, tagsOf(Tags));
      },
      RemoveTagsFromResource({ TagKeys }) {
        for (const name of TagKeys) delete tags[name];
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

describe("DatabaseMigrationServiceReplicationInstance", () => {
  const deploy = (settings: object = {}) =>
    fake.deploy(() => {
      new DatabaseMigrationServiceReplicationInstance("server", {
        config: {
          ReplicationInstanceIdentifier: "orders",
          ReplicationInstanceClass: "dms.t3.medium",
          PubliclyAccessible: false,
          ...settings,
        },
      });
    });

  it("waits until the instance is available, and deletes it once", async () => {
    await deploy({ Tags: { team: "data" } });
    expect(fake.takeWrites()).toEqual([
      [
        "CreateReplicationInstance",
        {
          ReplicationInstanceIdentifier: "orders",
          ReplicationInstanceClass: "dms.t3.medium",
          PubliclyAccessible: false,
          Tags: [{ Key: "team", Value: "data" }],
        },
      ],
    ]);
    expect(statuses).toEqual([]);
    await deploy({ Tags: { team: "data" } });
    expect(calls()).toEqual([]);
    await fake.destroy();
    expect(calls()).toEqual(["DeleteReplicationInstance"]);
    expect(instance).toBeUndefined();
  });

  it("doesn't take over an instance, also after a lost answer", async () => {
    failures.CreateReplicationInstance = [
      awsError("ResourceAlreadyExistsFault"),
    ];
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    failures["CreateReplicationInstance:reply"] = [lost()];
    await expect(deploy()).rejects.toThrow();
    calls();
    await fake.destroy().catch(() => {});
    expect(calls()).toEqual([]);
    expect(instance).toBeDefined();
  });

  it("sends only what changed, once, and waits for it", async () => {
    await deploy();
    calls();
    const settings = {
      ReplicationInstanceClass: "dms.r5.large",
      AllocatedStorage: 100,
      VpcSecurityGroupIds: ["sg-1", "sg-2"],
      PreferredMaintenanceWindow: "sun:03:00-sun:03:30",
      Tags: { team: "data" },
    };
    await deploy(settings);
    expect(fake.takeWrites()).toEqual([
      [
        "ModifyReplicationInstance",
        {
          ReplicationInstanceArn: INSTANCE,
          ReplicationInstanceClass: "dms.r5.large",
          AllocatedStorage: 100,
          VpcSecurityGroupIds: ["sg-1", "sg-2"],
          ApplyImmediately: true,
        },
      ],
      ["AddTagsToResource", expect.anything()],
    ]);
    expect(instance!.ReplicationInstanceClass).toBe("dms.r5.large");
    instance!.VpcSecurityGroups.reverse();
    instance!.PreferredMaintenanceWindow = "Sun:03:00-Sun:03:30";
    await deploy(settings);
    expect(calls()).toEqual([]);
  });

  it("finds a security group that someone added", async () => {
    await deploy({ VpcSecurityGroupIds: ["sg-1"] });
    calls();
    instance!.VpcSecurityGroups.push({ VpcSecurityGroupId: "sg-9" });
    await deploy({ VpcSecurityGroupIds: ["sg-1"] });
    expect(calls()).toEqual(["ModifyReplicationInstance"]);
    expect(instance!.VpcSecurityGroups).toHaveLength(1);
  });

  it("keeps an upgrade by AWS, and refuses an older version", async () => {
    await deploy({ EngineVersion: "3.5.4" });
    calls();
    instance!.EngineVersion = "3.5.10";
    await deploy({ EngineVersion: "3.5.4" });
    expect(calls()).toEqual([]);
    await expect(deploy({ EngineVersion: "3.5.3" })).rejects.toThrow(
      "older engine version",
    );
    await deploy({ EngineVersion: "4.0.1", AllowMajorVersionUpgrade: true });
    expect(fake.takeWrites()).toEqual([
      [
        "ModifyReplicationInstance",
        {
          ReplicationInstanceArn: INSTANCE,
          EngineVersion: "4.0.1",
          AllowMajorVersionUpgrade: true,
          ApplyImmediately: true,
        },
      ],
    ]);
  });

  it("refuses smaller storage, also after growth in AWS", async () => {
    await deploy({ AllocatedStorage: 50 });
    calls();
    await expect(deploy({ AllocatedStorage: 20 })).rejects.toThrow("smaller");
    instance!.AllocatedStorage = 200;
    await expect(deploy({ AllocatedStorage: 50 })).rejects.toThrow("smaller");
    await expect(deploy({ AllocatedStorage: 100 })).rejects.toThrow("smaller");
    await expect(deploy()).rejects.toThrow("how to remove AllocatedStorage");
    expect(calls()).toEqual([]);
  });

  it("refuses to replace the instance", async () => {
    await deploy();
    calls();
    await expect(deploy({ PubliclyAccessible: true })).rejects.toThrow(
      "can't change PubliclyAccessible",
    );
    expect(calls()).toEqual([]);
  });

  it("refuses MultiAZ with a zone", async () => {
    await expect(
      deploy({ MultiAZ: true, AvailabilityZone: "eu-west-1a" }),
    ).rejects.toThrow("can't have AvailabilityZone");
    expect(calls()).toEqual([]);
  });

  it("reports an instance that can't become available", async () => {
    await deploy();
    statuses = ["incompatible-network"];
    await expect(deploy()).rejects.toThrow("has the status incompatible");
  });

  it("says that the tasks have to be deleted first", async () => {
    await deploy();
    calls();
    failures.DeleteReplicationInstance = [
      awsError("InvalidResourceStateFault", "The instance has tasks."),
    ];
    await expect(fake.destroy()).rejects.toThrow(
      "Delete all its replication tasks first",
    );
    expect(instance).toBeDefined();
    // An instance that is changing gets another try.
    statuses = ["modifying"];
    failures.DeleteReplicationInstance = [
      awsError("InvalidResourceStateFault", "The instance is changing."),
    ];
    await fake.destroy();
    expect(instance).toBeUndefined();
  });
});

describe("DatabaseMigrationServiceReplicationConfig", () => {
  const mappings = { rules: [{ "rule-type": "selection", "rule-id": "1" }] };
  const settings = { Logging: { EnableLogging: true } };
  const deploy = (changes: object = {}) =>
    fake.deploy(() => {
      new DatabaseMigrationServiceReplicationConfig("copy", {
        config: {
          ReplicationConfigIdentifier: "orders",
          SourceEndpointArn: "arn:source",
          TargetEndpointArn: "arn:target",
          ReplicationType: "full-load",
          ComputeConfig: { MaxCapacityUnits: 4 },
          TableMappings: JSON.stringify(mappings),
          ReplicationSettings: JSON.stringify(settings),
          ...changes,
        },
      });
    });

  it("ignores another format of the JSON and what AWS fills in", async () => {
    await deploy();
    expect(calls()).toEqual(["CreateReplicationConfig"]);
    config!.TableMappings = JSON.stringify(mappings, null, 2);
    config!.ReplicationSettings = JSON.stringify({
      FullLoadSettings: { CommitRate: 10_000 },
      Logging: { LogComponents: [], EnableLogging: true },
    });
    await deploy();
    expect(calls()).toEqual([]);
    await fake.destroy();
    expect(calls()).toEqual(["DeleteReplicationConfig"]);
    expect(config).toBeUndefined();
  });

  it("sends all settings, with the capacity and network of AWS", async () => {
    await deploy();
    calls();
    config!.ReplicationSettings = '{"Logging":{"EnableLogging":false}}';
    await deploy();
    await deploy({ Tags: { team: "data" } });
    expect(fake.takeWrites()).toEqual([
      [
        "ModifyReplicationConfig",
        {
          ReplicationConfigArn: CONFIG,
          ReplicationConfigIdentifier: "orders",
          SourceEndpointArn: "arn:source",
          TargetEndpointArn: "arn:target",
          ReplicationType: "full-load",
          TableMappings: JSON.stringify(mappings),
          ReplicationSettings: JSON.stringify(settings),
          ComputeConfig: {
            AvailabilityZone: "eu-west-1a",
            KmsKeyId: "arn:aws:kms:eu-west-1:1:key/a",
            MaxCapacityUnits: 4,
            MinCapacityUnits: 1,
          },
        },
      ],
      ["AddTagsToResource", expect.anything()],
    ]);
  });

  it("leaves the zone out for MultiAZ", async () => {
    await deploy({
      ComputeConfig: { MaxCapacityUnits: 4, AvailabilityZone: "eu-west-1a" },
    });
    calls();
    await deploy({ ComputeConfig: { MaxCapacityUnits: 4, MultiAZ: true } });
    const [[, request]] = fake.takeWrites() as [[string, any]];
    expect(request.ComputeConfig.AvailabilityZone).toBeUndefined();
    await deploy({ ComputeConfig: { MaxCapacityUnits: 8, MultiAZ: false } });
    expect(config!.ComputeConfig.MultiAZ).toBe(false);
  });

  it("refuses to remove a setting", async () => {
    await deploy({
      ComputeConfig: { MaxCapacityUnits: 4, MinCapacityUnits: 2 },
    });
    calls();
    await expect(deploy()).rejects.toThrow("ComputeConfig.MinCapacityUnits");
    const ComputeConfig = { MaxCapacityUnits: 4, MinCapacityUnits: 2 };
    await expect(
      deploy({ ComputeConfig, ReplicationSettings: "{}" }),
    ).rejects.toThrow("ReplicationSettings.Logging");
    await expect(
      deploy({ ComputeConfig, ReplicationSettings: undefined }),
    ).rejects.toThrow("how to remove ReplicationSettings");
    expect(calls()).toEqual([]);
  });

  it("says to stop a replication that runs", async () => {
    await deploy();
    failures = {
      ModifyReplicationConfig: [awsError("InvalidResourceStateFault", "Runs.")],
      DeleteReplicationConfig: [awsError("InvalidResourceStateFault", "Runs.")],
    };
    await expect(deploy({ ReplicationType: "cdc" })).rejects.toThrow(
      "Stop its replication in DMS",
    );
    await expect(fake.destroy()).rejects.toThrow("stop it in DMS first");
    expect(config).toBeDefined();
  });

  it("doesn't take over a configuration, or replace its own", async () => {
    failures.CreateReplicationConfig = [awsError("ResourceAlreadyExistsFault")];
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    await deploy();
    calls();
    await expect(deploy({ ResourceIdentifier: "other" })).rejects.toThrow(
      "can't change ResourceIdentifier",
    );
    expect(calls()).toEqual([]);
  });

  it.each([
    [{ TableMappings: "not json" }, "Expected a JSON object"],
    [{ ComputeConfig: { MaxCapacityUnits: 3 } }, "Expected 1, 2, 4"],
    [
      { ComputeConfig: { MaxCapacityUnits: 2, MinCapacityUnits: 4 } },
      "can't be larger",
    ],
    [
      {
        ComputeConfig: {
          MaxCapacityUnits: 2,
          MultiAZ: true,
          AvailabilityZone: "a",
        },
      },
      "can't go with MultiAZ",
    ],
  ])("refuses %j", async (changes, message) => {
    await expect(deploy(changes)).rejects.toThrow(message);
    expect(calls()).toEqual([]);
  });
});
