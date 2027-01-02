import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyspacesKeyspace, KeyspacesTable } from "src/resources/keyspaces";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

let keyspace: Record<string, any> | undefined;
let table: Record<string, any> | undefined;
/** The tables that someone else made. */
let otherTables: string[];
let scaling: Record<string, any>;
let replicaScaling: Record<string, any>[];
/** The statuses that the next reads return before the real one. */
let statuses: string[];
let tags: Record<string, Record<string, string>>;
let lostReplies: Error[];
let fake: ReturnType<typeof fakeDeploys>;

const missing = () => awsError("ResourceNotFoundException", "Missing.", 400);
const conflict = () => awsError("ConflictException", "It exists.", 400);
const keyspaceArn = "arn:aws:cassandra:us-west-2:123456789012:/keyspace/shop/";
const tableArn = `${keyspaceArn}table/orders`;
const tagsOf = (list: { key: string; value: string }[] = []) =>
  Object.fromEntries(list.map(({ key, value }) => [key, value]));
/** Returns the next status. Fails once the resource is gone. */
const settle = () => {
  const status = statuses.shift();
  if (status === "GONE") throw missing();
  return status ?? "ACTIVE";
};

beforeEach(() => {
  keyspace = table = undefined;
  otherTables = [];
  scaling = {};
  replicaScaling = [];
  statuses = [];
  tags = {};
  lostReplies = [];
  fake = fakeDeploys(
    sdkClient("keyspaces", "KeyspacesClient"),
    [KeyspacesKeyspace, KeyspacesTable],
    {
      CreateKeyspace({ keyspaceName, replicationSpecification, tags: list }) {
        if (keyspace) throw conflict();
        keyspace = {
          keyspaceName,
          resourceArn: keyspaceArn,
          replicationStrategy:
            replicationSpecification?.replicationStrategy ?? "SINGLE_REGION",
          replicationRegions: replicationSpecification?.regionList,
        };
        tags[keyspaceArn] = tagsOf(list);
        statuses = ["CREATING"];
        const error = lostReplies.shift();
        if (error) throw error;
        return { resourceArn: keyspaceArn };
      },
      GetKeyspace() {
        if (!keyspace) throw missing();
        return {
          ...keyspace,
          replicationGroupStatuses: [
            { region: "us-west-2", keyspaceStatus: settle() },
          ],
        };
      },
      UpdateKeyspace({ replicationSpecification }) {
        expect(statuses).toEqual([]);
        keyspace!.replicationStrategy = "MULTI_REGION";
        keyspace!.replicationRegions = replicationSpecification.regionList;
        statuses = ["UPDATING"];
      },
      DeleteKeyspace() {
        statuses = ["ACTIVE", "DELETING", "GONE"];
      },
      ListTables({ nextToken }) {
        const names = [...otherTables, ...(table ? ["orders"] : [])];
        return {
          tables: (nextToken ? names.slice(1) : names.slice(0, 1)).map(
            (tableName) => ({ tableName }),
          ),
          nextToken: !nextToken && names.length > 1 ? "2" : undefined,
        };
      },

      CreateTable({ tags: list, autoScalingSpecification, ...input }) {
        if (table) throw conflict();
        table = {
          capacitySpecification: { throughputMode: "PAY_PER_REQUEST" },
          ...input,
          resourceArn: tableArn,
        };
        scaling = autoScalingSpecification ?? {};
        tags[tableArn] = tagsOf(list);
        statuses = ["CREATING"];
        const error = lostReplies.shift();
        if (error) throw error;
        return { resourceArn: tableArn };
      },
      GetTable() {
        if (!table) throw missing();
        const live = table;
        if (statuses[0] === "GONE") table = undefined;
        const status = settle();
        return { ...live, status: live.broken ?? status };
      },
      GetTableAutoScalingSettings: () => ({
        autoScalingSpecification: scaling,
        replicaSpecifications: replicaScaling,
      }),
      UpdateTable({ keyspaceName: _, tableName: _name, ...input }) {
        expect(statuses).toEqual([]);
        const { addColumns, autoScalingSpecification, ...rest } = input;
        table!.schemaDefinition.allColumns.push(...(addColumns ?? []));
        Object.assign(scaling, autoScalingSpecification);
        Object.assign(table!, rest);
        statuses = ["UPDATING"];
      },
      DeleteTable() {
        expect(statuses).toEqual([]);
        statuses = ["ACTIVE", "DELETING", "GONE"];
      },

      ListTagsForResource: ({ resourceArn }) => ({
        tags: Object.entries(tags[resourceArn]!).map(([key, value]) => ({
          key,
          value,
        })),
      }),
      TagResource({ resourceArn, tags: list }) {
        Object.assign(tags[resourceArn]!, tagsOf(list));
      },
      UntagResource({ resourceArn, tags: list }) {
        for (const { key, value } of list) {
          expect(tags[resourceArn]![key]).toBe(value);
          delete tags[resourceArn]![key];
        }
      },
    },
  );
  vi.stubEnv("AWS_REGION", "us-west-2");
});

afterEach(() => fake.restore());

type KeyspaceConfig = ConstructorParameters<
  typeof KeyspacesKeyspace
>[1]["config"];
type TableConfig = ConstructorParameters<typeof KeyspacesTable>[1]["config"];

const deployKeyspace = (config: Partial<KeyspaceConfig> = {}) =>
  fake.deploy(() => {
    new KeyspacesKeyspace("keyspace", {
      config: { KeyspaceName: "shop", ...config },
    });
  });
const deployTable = (config: Partial<TableConfig> = {}) =>
  fake.deploy(() => {
    new KeyspacesTable("table", { config: { ...base, ...config } });
  });
const calls = () => fake.takeWrites().map(([call]) => call);
const updates = () =>
  fake
    .takeWrites()
    .map(([, { keyspaceName: _, tableName: _name, ...input }]) => input);
const timeout = () => awsError("InternalServerException", "Internal.", 500);

const SchemaDefinition = {
  allColumns: [
    { name: "id", type: "uuid" },
    { name: "total", type: "int" },
  ],
  partitionKeys: [{ name: "id" }],
};
const base = {
  KeyspaceName: "shop",
  TableName: "orders",
  SchemaDefinition,
} satisfies TableConfig;
const multi = (...regionList: string[]) => ({
  ReplicationSpecification: {
    replicationStrategy: "MULTI_REGION" as const,
    regionList,
  },
});

describe("KeyspacesKeyspace", () => {
  it("creates a keyspace, changes its tags and deletes it", async () => {
    await deployKeyspace({ Tags: { team: "a", old: "x" } });
    await deployKeyspace({ Tags: { team: "a", old: "x" } });
    expect(calls()).toEqual(["CreateKeyspace"]);
    await deployKeyspace({ Tags: { team: "b" } });
    expect(calls()).toEqual(["UntagResource", "TagResource"]);
    expect(tags[keyspaceArn]).toEqual({ team: "b" });
    await fake.destroy();
    expect(calls()).toEqual(["DeleteKeyspace"]);
  });

  it("adds Regions one by one, and removes none", async () => {
    await deployKeyspace();
    calls();
    const three = multi("us-west-2", "us-east-1", "eu-west-1");
    await deployKeyspace(three);
    expect(
      updates().map((input) => input.replicationSpecification.regionList),
    ).toEqual([
      ["us-west-2", "us-east-1"],
      ["us-west-2", "us-east-1", "eu-west-1"],
    ]);
    keyspace!.replicationRegions.reverse();
    await deployKeyspace(three);
    await expect(
      deployKeyspace(multi("us-west-2", "us-east-1")),
    ).rejects.toThrow("can't remove the Region eu-west-1");
    await deployKeyspace();
    expect(calls()).toEqual([]);
  });

  it("refuses to leave out a Region that someone else added", async () => {
    await deployKeyspace(multi("us-west-2", "us-east-1"));
    calls();
    keyspace!.replicationRegions.push("eu-west-1");
    await expect(
      deployKeyspace(multi("us-west-2", "us-east-1")),
    ).rejects.toThrow("is in us-west-2, us-east-1, eu-west-1");
    await expect(
      deployKeyspace(multi("us-east-1", "eu-west-1")),
    ).rejects.toThrow();
    expect(calls()).toEqual([]);
  });

  it("doesn't delete a keyspace with tables", async () => {
    await deployKeyspace();
    calls();
    otherTables = ["carts", "users"];
    await expect(fake.destroy()).rejects.toThrow("its tables carts, users");
    expect(calls()).toEqual([]);
    otherTables = [];
    await fake.destroy();
    expect(calls()).toEqual(["DeleteKeyspace"]);
  });

  it("doesn't take over a keyspace, also after a lost reply", async () => {
    lostReplies = Array.from({ length: 9 }, timeout);
    await expect(deployKeyspace()).rejects.toThrow();
    statuses = [];
    lostReplies = [];
    await expect(deployKeyspace()).rejects.toThrow(
      "already has a keyspace shop",
    );
    calls();
    await expect(fake.destroy()).rejects.toThrow("Check ownership");
    expect(calls()).toEqual([]);
  });

  it("needs the Region of the deploy", async () => {
    await expect(
      deployKeyspace(multi("us-east-1", "eu-west-1")),
    ).rejects.toThrow("must have us-west-2");
  });
});

describe("KeyspacesTable", () => {
  const provisioned = {
    throughputMode: "PROVISIONED" as const,
    readCapacityUnits: 5,
    writeCapacityUnits: 5,
  };
  const scale = {
    autoScalingDisabled: false,
    minimumUnits: 5,
    maximumUnits: 50,
    scalingPolicy: {
      targetTrackingScalingPolicyConfiguration: { targetValue: 70 },
    },
  };

  it("creates a table, and then changes nothing", async () => {
    const config: Partial<TableConfig> = {
      Comment: "Orders",
      CapacitySpecification: provisioned,
      AutoScalingSpecification: { readCapacityAutoScaling: scale },
      EncryptionSpecification: { type: "AWS_OWNED_KMS_KEY" },
      PointInTimeRecovery: { status: "DISABLED" },
      DefaultTimeToLive: 0,
      CdcSpecification: { status: "DISABLED" },
      Tags: { team: "a" },
    };
    await deployTable(config);
    // Auto scaling changes the capacity that it controls.
    table!.capacitySpecification.readCapacityUnits = 30;
    await deployTable(config);
    expect(calls()).toEqual(["CreateTable"]);
  });

  it("makes one update for each setting", async () => {
    await deployTable();
    calls();
    const config: Partial<TableConfig> = {
      SchemaDefinition: {
        ...SchemaDefinition,
        allColumns: [
          ...SchemaDefinition.allColumns,
          { name: "note", type: "text" },
        ],
      },
      CapacitySpecification: provisioned,
      AutoScalingSpecification: { writeCapacityAutoScaling: scale },
      PointInTimeRecovery: { status: "ENABLED" },
      Ttl: { status: "ENABLED" },
      DefaultTimeToLive: 60,
      ClientSideTimestamps: { status: "ENABLED" },
      CdcSpecification: { status: "ENABLED", viewType: "KEYS_ONLY" },
      WarmThroughputSpecification: { readUnitsPerSecond: 100 },
      Tags: { team: "a" },
    };
    await deployTable(config);
    const sent = updates();
    expect(sent.slice(0, -1)).toEqual([
      { pointInTimeRecovery: { status: "ENABLED" } },
      { addColumns: [{ name: "note", type: "text" }] },
      { clientSideTimestamps: { status: "ENABLED" } },
      { ttl: { status: "ENABLED" } },
      { defaultTimeToLive: 60 },
      {
        capacitySpecification: provisioned,
        autoScalingSpecification: { writeCapacityAutoScaling: scale },
      },
      { warmThroughputSpecification: { readUnitsPerSecond: 100 } },
      { cdcSpecification: { status: "ENABLED", viewType: "KEYS_ONLY" } },
    ]);
    table!.warmThroughputSpecification = { readUnitsPerSecond: 900 };
    await deployTable(config);
    expect(calls()).toEqual([]);

    // Auto scaling keeps the write capacity that it chose.
    table!.capacitySpecification.writeCapacityUnits = 40;
    await deployTable({
      ...config,
      CapacitySpecification: { ...provisioned, readCapacityUnits: 9 },
    });
    expect(updates()).toEqual([
      {
        capacitySpecification: {
          ...provisioned,
          readCapacityUnits: 9,
          writeCapacityUnits: 40,
        },
      },
    ]);
  }, 20_000);

  it("leaves a column and a setting of someone else alone", async () => {
    await deployTable();
    calls();
    table!.schemaDefinition.allColumns.push({ name: "extra", type: "text" });
    table!.pointInTimeRecovery = { status: "ENABLED" };
    await deployTable({ DefaultTimeToLive: 60 });
    expect(updates()).toEqual([{ defaultTimeToLive: 60 }]);
  });

  it("turns protection on again that someone turned off", async () => {
    const config = { PointInTimeRecovery: { status: "ENABLED" as const } };
    await deployTable(config);
    calls();
    table!.pointInTimeRecovery = { status: "DISABLED" };
    await deployTable(config);
    expect(table!.pointInTimeRecovery).toEqual({ status: "ENABLED" });
    await expect(deployTable()).rejects.toThrow(
      "Keyspaces keeps PointInTimeRecovery",
    );
  });

  it("removes no column, until someone has dropped it", async () => {
    await deployTable();
    calls();
    const smaller = {
      SchemaDefinition: {
        ...SchemaDefinition,
        allColumns: SchemaDefinition.allColumns.slice(0, 1),
      },
    };
    await expect(deployTable(smaller)).rejects.toThrow("Put total back");
    expect(calls()).toEqual([]);
    table!.schemaDefinition.allColumns.pop();
    await deployTable(smaller);
    expect(calls()).toEqual([]);
  });

  it.each<[string, Partial<TableConfig>, string]>([
    [
      "a key",
      {
        SchemaDefinition: {
          ...SchemaDefinition,
          partitionKeys: [{ name: "total" }],
        },
      },
      "uses partitionKeys only when it creates",
    ],
    [
      "a type",
      {
        SchemaDefinition: {
          ...SchemaDefinition,
          allColumns: [
            { name: "id", type: "uuid" },
            { name: "total", type: "bigint" },
          ],
        },
      },
      "from int to bigint",
    ],
    ["the name", { TableName: "renamed" }, "Cannot replace"],
    ["the comment", { Comment: "New" }, "Cannot replace"],
    [
      "the view",
      { CdcSpecification: { status: "ENABLED", viewType: "KEYS_ONLY" } },
      "can't change the viewType",
    ],
  ])("refuses to change %s", async (_, change, message) => {
    await deployTable({ CdcSpecification: { status: "ENABLED" } });
    calls();
    const config = { CdcSpecification: { status: "ENABLED" as const } };
    await expect(deployTable({ ...config, ...change })).rejects.toThrow(
      message,
    );
    expect(calls()).toEqual([]);
  });

  it("turns auto scaling off, and can then drop it", async () => {
    const config: Partial<TableConfig> = {
      CapacitySpecification: provisioned,
      AutoScalingSpecification: { readCapacityAutoScaling: scale },
    };
    await deployTable(config);
    await expect(
      deployTable({ CapacitySpecification: provisioned }),
    ).rejects.toThrow("Keyspaces keeps AutoScalingSpecification");
    calls();
    const off = {
      readCapacityAutoScaling: { autoScalingDisabled: true },
    };
    await deployTable({ ...config, AutoScalingSpecification: off });
    expect(updates()).toEqual([{ autoScalingSpecification: off }]);
    await deployTable({
      CapacitySpecification: { throughputMode: "PAY_PER_REQUEST" },
    });
    expect(calls()).toEqual(["UpdateTable"]);
  });

  it("changes the read capacity of one Region", async () => {
    const at = (readCapacityUnits: number): Partial<TableConfig> => ({
      CapacitySpecification: provisioned,
      ReplicaSpecifications: [{ region: "us-east-1", readCapacityUnits }],
    });
    await deployTable(at(5));
    table!.replicaSpecifications = [
      { region: "us-east-1", capacitySpecification: { readCapacityUnits: 5 } },
    ];
    await deployTable(at(5));
    expect(calls()).toEqual(["CreateTable"]);
    await deployTable(at(8));
    expect(updates()).toEqual([
      {
        replicaSpecifications: [{ region: "us-east-1", readCapacityUnits: 8 }],
      },
    ]);
  });

  it("only changes the key of a table whose key is gone", async () => {
    await deployTable();
    calls();
    table!.broken = "INACCESSIBLE_ENCRYPTION_CREDENTIALS";
    await expect(deployTable({ DefaultTimeToLive: 60 })).rejects.toThrow(
      "can't use the KMS key",
    );
    await deployTable({
      EncryptionSpecification: {
        type: "CUSTOMER_MANAGED_KMS_KEY",
        kmsKeyIdentifier: "arn:aws:kms:us-west-2:123456789012:key/1",
      },
    }).catch(() => {});
    expect(calls()).toContain("UpdateTable");
  });

  it("doesn't take over a table, also after a lost reply", async () => {
    lostReplies = Array.from({ length: 9 }, timeout);
    await expect(deployTable()).rejects.toThrow();
    statuses = [];
    lostReplies = [];
    await expect(deployTable()).rejects.toThrow("already has a table orders");
    calls();
    await expect(fake.destroy()).rejects.toThrow("Check ownership");
    expect(calls()).toEqual([]);
  });

  it("is deleted once, and before its keyspace", async () => {
    await fake.deploy(() => {
      const keyspace = new KeyspacesKeyspace("keyspace", {
        config: { KeyspaceName: "shop" },
      });
      new KeyspacesTable("table", {
        config: { ...base, KeyspaceName: keyspace.outputRef("KeyspaceName") },
      });
    });
    calls();
    await fake.destroy();
    expect(calls()).toEqual(["DeleteTable", "DeleteKeyspace"]);
  });

  it("waits for a table that is changing before it deletes it", async () => {
    await deployTable();
    calls();
    statuses = ["UPDATING", "UPDATING"];
    await fake.destroy();
    expect(calls()).toEqual(["DeleteTable"]);
  });
});
