import { STSClient } from "@aws-sdk/client-sts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AwsError,
  AwsNetworkError,
  type ErrorKind,
} from "@notation/blueprints-aws-dynamodb";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import {
  createResourceRegistry,
  type ReconcilerEventEmitter,
} from "@notation/reconciler";
import {
  collectResourceGraph,
  ResourceOperationPendingError,
} from "@notation/resource";
import { Table, type TableParams } from "src/resources/dynamodb";
import { settle } from "src/resources/dynamodb-table-changes";
import { dynamoDbClient } from "src/resources/utils/aws-clients";

// Most of these tests run whole deploys, because the engine decides what is a
// change, what is drift and what an interrupted create owns. DynamoDB and STS
// are faked at their clients. The fake refuses what the blueprints say that
// DynamoDB refuses.

const clock = vi.hoisted(() => ({ tick: () => {} }));
vi.mock("src/resources/sleep", () => ({
  sleep: async () => clock.tick(),
}));

const scope = { app: "shop", stage: "dev" };
const OLD_KEY = "arn:aws:kms:us-west-2:123456789012:key/old";
const NEW_KEY = "arn:aws:kms:us-west-2:123456789012:key/new";
const AWS_KEY = "arn:aws:kms:us-west-2:123456789012:key/aws-managed";

type Config = Omit<TableParams, "TableName">;
type FakeTable = {
  live: any;
  tags: Record<string, string>;
  ttl: string | undefined;
  ttlChanged: boolean;
  recovery: number | undefined;
};

let runtime: NodeDurableRuntime;
let tables: Map<string, FakeTable>;
let calls: [method: string, input: any][];
let executions: number;
/** Replaces the answer of a method, after its call is recorded. */
let intercept: Record<string, (input: any) => void>;

function refusal(call: string, code: string, message: string, kind: ErrorKind) {
  const details = { code, status: 400 };
  return new AwsError({
    service: "dynamodb",
    call,
    message,
    ...details,
    matched: { kind, ...details },
  });
}

const invalid = (message: string) =>
  refusal("UpdateTable", "ValidationException", message, "invalid input");

function find(TableName: string): FakeTable {
  const table = tables.get(TableName);
  if (table) return table;
  throw refusal(
    "DescribeTable",
    "ResourceNotFoundException",
    "Requested resource not found",
    "not found",
  );
}

const newIndex = (index: any, IndexStatus: string) => ({
  ...structuredClone(index),
  IndexStatus,
});

const encryption = ({ Enabled, KMSMasterKeyId }: any) =>
  Enabled
    ? { Status: "ENABLED", KMSMasterKeyArn: KMSMasterKeyId ?? AWS_KEY }
    : undefined;

function useDefinitions(live: any, added: any[] = []) {
  const used = [
    live,
    ...(live.LocalSecondaryIndexes ?? []),
    ...live.GlobalSecondaryIndexes,
  ].flatMap((entry) => entry.KeySchema.map((key: any) => key.AttributeName));
  const all = new Map(
    [...live.AttributeDefinitions, ...added].map((entry) => [
      entry.AttributeName,
      entry,
    ]),
  );
  // DynamoDB doesn't promise an order.
  live.AttributeDefinitions = [...new Set(used)]
    .map((name) => all.get(name))
    .reverse();
}

const answers: Record<string, (input: any) => unknown> = {
  describeTable: ({ TableName }) => ({
    Table: structuredClone(find(TableName).live),
  }),
  createTable(input) {
    const { TableName, Tags = [], ...rest } = input;
    tables.set(TableName, {
      live: {
        ...structuredClone(rest),
        TableName,
        TableArn: `arn:aws:dynamodb:us-west-2:123456789012:table/${TableName}`,
        TableStatus: "CREATING",
        BillingModeSummary: { BillingMode: input.BillingMode },
        DeletionProtectionEnabled: input.DeletionProtectionEnabled ?? false,
        GlobalSecondaryIndexes: (input.GlobalSecondaryIndexes ?? []).map(
          (index: any) => newIndex(index, "ACTIVE"),
        ),
        SSEDescription: encryption(input.SSESpecification ?? {}),
        TableClassSummary: input.TableClass && { TableClass: input.TableClass },
      },
      tags: Object.fromEntries(Tags.map((tag: any) => [tag.Key, tag.Value])),
      ttl: undefined,
      ttlChanged: false,
      recovery: undefined,
    });
  },
  updateTable({ TableName, ...change }) {
    const { live } = find(TableName);
    if (live.TableStatus !== "ACTIVE") throw invalid("The table is busy");
    const kinds = Object.keys(change).filter(
      (name) =>
        name !== "AttributeDefinitions" &&
        !(change.BillingMode && name !== "BillingMode"),
    );
    if (kinds.length !== 1) throw invalid(`One change at a time: ${kinds}`);
    if (change.StreamSpecification) {
      const on = change.StreamSpecification.StreamEnabled;
      if (on === Boolean(live.StreamSpecification)) {
        throw invalid("The stream already has this state");
      }
      live.StreamSpecification = on ? change.StreamSpecification : undefined;
      if (on) live.LatestStreamArn = `${live.TableArn}/stream/${calls.length}`;
    }
    if (change.SSESpecification) {
      if (!change.SSESpecification.Enabled && !live.SSEDescription) {
        throw invalid("Table is already encrypted by default");
      }
      live.SSEDescription = encryption(change.SSESpecification);
    }
    if (change.TableClass) {
      live.TableClassSummary = { TableClass: change.TableClass };
    }
    if (change.DeletionProtectionEnabled !== undefined) {
      live.DeletionProtectionEnabled = change.DeletionProtectionEnabled;
    }
    if (change.ProvisionedThroughput) {
      live.ProvisionedThroughput = change.ProvisionedThroughput;
    }
    const updates = change.GlobalSecondaryIndexUpdates ?? [];
    if (change.BillingMode) {
      if (
        change.BillingMode === "PROVISIONED" &&
        updates.length !== live.GlobalSecondaryIndexes.length
      ) {
        throw invalid("The capacity of an index is missing");
      }
      live.BillingModeSummary = { BillingMode: change.BillingMode };
    } else if (updates.length > 1) {
      throw invalid("One index at a time");
    }
    for (const { Create, Update, Delete } of updates) {
      const building = live.GlobalSecondaryIndexes.some(
        (index: any) => index.IndexStatus !== "ACTIVE",
      );
      if (building) throw invalid("An index is being changed");
      const index = live.GlobalSecondaryIndexes.find(
        (entry: any) => entry.IndexName === (Update ?? Delete)?.IndexName,
      );
      if (Create) {
        live.GlobalSecondaryIndexes.push(newIndex(Create, "CREATING"));
      }
      if (Update) Object.assign(index, Update);
      if (Delete) index.IndexStatus = "DELETING";
    }
    useDefinitions(live, change.AttributeDefinitions);
    live.TableStatus = "UPDATING";
  },
  deleteTable({ TableName }) {
    const { live } = find(TableName);
    if (live.DeletionProtectionEnabled) {
      throw refusal(
        "DeleteTable",
        "ValidationException",
        "Resource cannot be deleted as it is currently protected.",
        "refused",
      );
    }
    live.TableStatus = "DELETING";
  },
  describeTimeToLive: ({ TableName }) => {
    const { ttl } = find(TableName);
    return {
      TimeToLiveDescription: ttl
        ? { TimeToLiveStatus: "ENABLED", AttributeName: ttl }
        : { TimeToLiveStatus: "DISABLED" },
    };
  },
  updateTimeToLive({ TableName, TimeToLiveSpecification }) {
    const table = find(TableName);
    if (table.ttlChanged) {
      throw refusal(
        "UpdateTimeToLive",
        "ValidationException",
        "Time to live has been modified multiple times within a fixed interval",
        "retry",
      );
    }
    table.ttlChanged = true;
    table.ttl = TimeToLiveSpecification.Enabled
      ? TimeToLiveSpecification.AttributeName
      : undefined;
  },
  describeContinuousBackups: ({ TableName }) => {
    const { recovery } = find(TableName);
    return {
      ContinuousBackupsDescription: {
        ContinuousBackupsStatus: "ENABLED",
        PointInTimeRecoveryDescription: recovery
          ? {
              PointInTimeRecoveryStatus: "ENABLED",
              RecoveryPeriodInDays: recovery,
            }
          : { PointInTimeRecoveryStatus: "DISABLED" },
      },
    };
  },
  updateContinuousBackups({ TableName, PointInTimeRecoverySpecification: s }) {
    const table = find(TableName);
    table.recovery = s.PointInTimeRecoveryEnabled
      ? (s.RecoveryPeriodInDays ?? table.recovery ?? 35)
      : undefined;
  },
  listTagsOfResource: ({ ResourceArn }) => ({
    Tags: Object.entries({
      "aws:backup": "assigned",
      ...find(ResourceArn.split("/")[1]).tags,
    }).map(([Key, Value]) => ({ Key, Value })),
  }),
  tagResource({ ResourceArn, Tags }) {
    const { tags } = find(ResourceArn.split("/")[1]);
    for (const { Key, Value } of Tags) tags[Key] = Value;
  },
  untagResource({ ResourceArn, TagKeys }) {
    const { tags } = find(ResourceArn.split("/")[1]);
    for (const key of TagKeys) delete tags[key];
  },
};

/** Finishes what DynamoDB does in the background. */
function finishChanges() {
  for (const [name, { live }] of tables) {
    if (live.TableStatus === "DELETING") {
      tables.delete(name);
    } else if (live.TableStatus !== "ACTIVE") {
      live.TableStatus = "ACTIVE";
    } else {
      live.GlobalSecondaryIndexes = live.GlobalSecondaryIndexes.filter(
        (index: any) => index.IndexStatus !== "DELETING",
      ).map((index: any) => ({ ...index, IndexStatus: "ACTIVE" }));
      useDefinitions(live);
    }
  }
}

beforeEach(() => {
  vi.stubEnv("AWS_PROFILE", undefined);
  vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
  // Deploy checks the account with the built package, which shares this client.
  vi.spyOn(STSClient.prototype, "send").mockImplementation(async () => ({
    Account: "123456789012",
    Arn: "arn:aws:iam::123456789012:user/test",
  }));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  tables = new Map();
  calls = [];
  executions = 0;
  intercept = {};
  clock.tick = finishChanges;
  for (const [method, answer] of Object.entries(answers)) {
    vi.spyOn(dynamoDbClient() as any, method).mockImplementation(
      async (input: any) => {
        calls.push([method, structuredClone(input)]);
        intercept[method]?.(input);
        return answer(input) ?? {};
      },
    );
  }
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const types = (definitions: Record<string, "S" | "N" | "B">) =>
  Object.entries(definitions).map(([AttributeName, AttributeType]) => ({
    AttributeName,
    AttributeType,
  }));

const hash = (AttributeName: string) => [
  { AttributeName, KeyType: "HASH" as const },
];

const index = (name: string, attribute = name) => ({
  IndexName: `by-${name}`,
  KeySchema: hash(attribute),
  Projection: { ProjectionType: "ALL" as const },
});

const base: Config = {
  AttributeDefinitions: types({ id: "S" }),
  KeySchema: hash("id"),
  BillingMode: "PAY_PER_REQUEST",
};

async function run(workflowId: "deploy" | "destroy", config?: Config) {
  const { resources } = await collectResourceGraph(
    () => {
      if (config) new Table("orders", { config });
    },
    { scope },
  );
  calls = [];
  const decisions: string[] = [];
  const emit: ReconcilerEventEmitter = (event) => {
    if (event.event === "reconciler.deploy.decision") {
      decisions.push(event.decision);
    }
  };
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([Table]),
    emit,
    executionId: `${workflowId}-${++executions}`,
    maxOperationAttempts: 2,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({
        ...options,
        workflowId,
        params: { approval: "all" },
      }));
  return decisions[0];
}

const deploy = (changes: Partial<Config> = {}) =>
  run("deploy", { ...base, ...changes });

const only = () => {
  expect(tables.size).toBe(1);
  return [...tables.values()][0]!;
};

const isRead = ([method]: [string, unknown]) => /^(describe|list)/.test(method);

/** The changes that the last run made, without the table's name or ARN. */
const writes = () =>
  calls
    .filter((call) => !isRead(call))
    .map(([method, { TableName, ResourceArn, ...input }]) => [method, input]);

const reads = () => [
  ...new Set(calls.filter(isRead).map(([method]) => method)),
];

const everySetting: Partial<Config> = {
  AttributeDefinitions: types({ id: "S", status: "S" }),
  GlobalSecondaryIndexes: [index("status")],
  StreamSpecification: { StreamEnabled: true, StreamViewType: "NEW_IMAGE" },
  SSESpecification: { Enabled: true, KMSMasterKeyId: OLD_KEY },
  TableClass: "STANDARD_INFREQUENT_ACCESS",
  DeletionProtectionEnabled: true,
  TimeToLiveSpecification: { Enabled: true, AttributeName: "expiresAt" },
  PointInTimeRecoverySpecification: {
    PointInTimeRecoveryEnabled: true,
    RecoveryPeriodInDays: 7,
  },
  Tags: { team: "shop" },
};

const useAwsOwnedKey = [
  "updateTable",
  { SSESpecification: { Enabled: false } },
];
const useAwsManagedKey = [
  "updateTable",
  { SSESpecification: { Enabled: true, SSEType: "KMS" } },
];

/**
 * Deploys the changes with an expiry that DynamoDB refuses. Expiry is the last
 * change, so the others are made, but the state doesn't have them.
 */
async function failAtExpiry(changes: Partial<Config>) {
  only().ttlChanged = true;
  await expect(
    deploy({
      ...changes,
      TimeToLiveSpecification: { Enabled: true, AttributeName: "expiresAt" },
    }),
  ).rejects.toThrow("one change");
}

describe("settings", () => {
  it("creates a table with every setting, and then changes nothing", async () => {
    await deploy(everySetting);
    expect(writes().map(([method]) => method)).toEqual([
      "createTable",
      "updateContinuousBackups",
      "updateTimeToLive",
    ]);
    const table = only();
    expect(table.live.TableName).toMatch(/^shop--dev--orders-[0-9a-f]{8}$/);
    expect(table).toMatchObject({
      ttl: "expiresAt",
      recovery: 7,
      tags: { team: "shop" },
      live: { SSEDescription: { KMSMasterKeyArn: OLD_KEY } },
    });

    await expect(deploy(everySetting)).resolves.toBe("noop");
    expect(writes()).toEqual([]);
  });

  it("neither reads nor changes a setting that config never set", async () => {
    await deploy();
    const table = only();
    table.tags = { team: "data" };
    table.ttl = "expiresAt";
    table.recovery = 35;
    Object.assign(table.live, {
      DeletionProtectionEnabled: true,
      StreamSpecification: { StreamEnabled: true, StreamViewType: "NEW_IMAGE" },
      SSEDescription: { Status: "ENABLED", KMSMasterKeyArn: OLD_KEY },
      TableClassSummary: { TableClass: "STANDARD_INFREQUENT_ACCESS" },
      AttributeDefinitions: types({ status: "S", id: "S" }),
      GlobalSecondaryIndexes: [newIndex(index("status"), "ACTIVE")],
    });
    const before = structuredClone(table);

    await expect(deploy()).resolves.toBe("noop");
    expect(reads()).toEqual(["describeTable"]);

    // An update of another setting leaves them alone too.
    await expect(deploy({ TableClass: "STANDARD" })).resolves.toBe("update");
    expect(writes()).toEqual([["updateTable", { TableClass: "STANDARD" }]]);
    before.live.TableClassSummary.TableClass = "STANDARD";
    expect(only()).toEqual(before);
  });

  it("puts back the defaults of what config removes, one change at a time", async () => {
    await deploy(everySetting);
    only().ttlChanged = false;
    const recovery = {
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
    } as const;

    await deploy(recovery);
    expect(writes()).toEqual([
      ["untagResource", { TagKeys: ["team"] }],
      // The period also goes back to its default.
      [
        "updateContinuousBackups",
        {
          PointInTimeRecoverySpecification: {
            PointInTimeRecoveryEnabled: true,
            RecoveryPeriodInDays: 35,
          },
        },
      ],
      ["updateTable", { DeletionProtectionEnabled: false }],
      ["updateTable", { StreamSpecification: { StreamEnabled: false } }],
      ["updateTable", { TableClass: "STANDARD" }],
      [
        "updateTable",
        {
          GlobalSecondaryIndexUpdates: [{ Delete: { IndexName: "by-status" } }],
        },
      ],
      ["updateTable", { SSESpecification: { Enabled: false } }],
      [
        "updateTimeToLive",
        {
          TimeToLiveSpecification: {
            Enabled: false,
            AttributeName: "expiresAt",
          },
        },
      ],
    ]);
    expect(only().live.GlobalSecondaryIndexes).toEqual([]);

    // Another team can manage them from now on.
    only().tags = { team: "data" };
    only().live.DeletionProtectionEnabled = true;
    await expect(deploy(recovery)).resolves.toBe("noop");
  });

  it("repairs drift of the settings in config", async () => {
    await deploy(everySetting);
    const table = only();
    table.tags = { team: "data", extra: "1" };
    table.live.DeletionProtectionEnabled = false;
    table.live.StreamSpecification.StreamViewType = "KEYS_ONLY";

    await expect(deploy(everySetting)).resolves.toBe("drift-update");
    expect(writes()).toEqual([
      ["untagResource", { TagKeys: ["extra"] }],
      ["tagResource", { Tags: [{ Key: "team", Value: "shop" }] }],
      ["updateTable", { DeletionProtectionEnabled: true }],
      ["updateTable", { StreamSpecification: { StreamEnabled: false } }],
      [
        "updateTable",
        { StreamSpecification: everySetting.StreamSpecification },
      ],
    ]);
  });

  it("changes the encryption key, also back to the AWS managed key", async () => {
    const withKey = (KMSMasterKeyId?: string) => ({
      SSESpecification: {
        Enabled: true as const,
        ...(KMSMasterKeyId && { KMSMasterKeyId }),
      },
    });
    await deploy(withKey(OLD_KEY));
    await deploy(withKey(NEW_KEY));
    expect(only().live.SSEDescription.KMSMasterKeyArn).toBe(NEW_KEY);
    await deploy(withKey());
    expect(writes()).toEqual([useAwsManagedKey]);
    expect(only().live.SSEDescription.KMSMasterKeyArn).toBe(AWS_KEY);
    await expect(deploy(withKey())).resolves.toBe("noop");
  });

  describe("when the table has a KMS key that the state doesn't have", () => {
    const awsManaged = { SSESpecification: { Enabled: true } } as const;

    it.each<[string, Config["SSESpecification"]]>([
      ["no encryption setting", undefined],
      ["the AWS managed key", { Enabled: true }],
      ["another key", { Enabled: true, KMSMasterKeyId: OLD_KEY }],
    ])(
      "goes back to the AWS managed key after an unfinished update from %s",
      async (_name, SSESpecification) => {
        await deploy({ SSESpecification });
        await failAtExpiry({
          SSESpecification: { Enabled: true, KMSMasterKeyId: NEW_KEY },
        });
        expect(only().live.SSEDescription.KMSMasterKeyArn).toBe(NEW_KEY);

        await expect(deploy(awsManaged)).resolves.toBe("update");
        expect(writes()).toEqual([useAwsOwnedKey, useAwsManagedKey]);
        expect(only().live.SSEDescription.KMSMasterKeyArn).toBe(AWS_KEY);
        await expect(deploy(awsManaged)).resolves.toBe("noop");
      },
    );

    it("changes a key that was set outside Notation, also when a deploy stops halfway", async () => {
      await deploy();
      only().live.SSEDescription = {
        Status: "ENABLED",
        KMSMasterKeyArn: OLD_KEY,
      };
      intercept.updateTable = ({ SSESpecification }) => {
        if (SSESpecification.Enabled) throw invalid("Try later");
      };
      await expect(deploy(awsManaged)).rejects.toThrow("Try later");
      expect(only().live.SSEDescription).toBeUndefined();

      intercept = {};
      await deploy(awsManaged);
      expect(writes()).toEqual([useAwsManagedKey]);
      expect(only().live.SSEDescription.KMSMasterKeyArn).toBe(AWS_KEY);
    });
  });

  it.each<[string, Config["PointInTimeRecoverySpecification"]]>([
    ["no recovery setting", undefined],
    ["recovery without a period", { PointInTimeRecoveryEnabled: true }],
  ])(
    "goes back to 35 days of recovery after an unfinished update from %s",
    async (_name, PointInTimeRecoverySpecification) => {
      await deploy({ PointInTimeRecoverySpecification });
      await failAtExpiry({
        PointInTimeRecoverySpecification: {
          PointInTimeRecoveryEnabled: true,
          RecoveryPeriodInDays: 7,
        },
      });
      expect(only().recovery).toBe(7);

      await deploy({
        PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
      });
      expect(only().recovery).toBe(35);
    },
  );

  it("explains that expiry changes once an hour, and finishes the change later", async () => {
    await deploy({
      TimeToLiveSpecification: { Enabled: true, AttributeName: "expiresAt" },
    });
    const off = { TimeToLiveSpecification: { Enabled: false } } as const;
    await expect(deploy(off)).rejects.toThrow("one change");
    only().ttlChanged = false;
    await deploy(off);
    expect(only().ttl).toBeUndefined();
  });
});

describe("indexes and capacity", () => {
  it("deletes the old index, then creates the new ones one by one", async () => {
    await deploy({
      AttributeDefinitions: types({ id: "S", status: "S" }),
      GlobalSecondaryIndexes: [index("status")],
    });
    await deploy({
      AttributeDefinitions: types({ id: "S", a: "S", b: "N" }),
      GlobalSecondaryIndexes: [index("a"), index("b")],
    });
    expect(writes()).toEqual([
      [
        "updateTable",
        {
          GlobalSecondaryIndexUpdates: [{ Delete: { IndexName: "by-status" } }],
        },
      ],
      [
        "updateTable",
        {
          AttributeDefinitions: types({ a: "S" }),
          GlobalSecondaryIndexUpdates: [{ Create: index("a") }],
        },
      ],
      [
        "updateTable",
        {
          AttributeDefinitions: types({ b: "N" }),
          GlobalSecondaryIndexUpdates: [{ Create: index("b") }],
        },
      ],
    ]);
    expect(
      only().live.GlobalSecondaryIndexes.map((entry: any) => entry.IndexStatus),
    ).toEqual(["ACTIVE", "ACTIVE"]);
  });

  it("builds an index again when the type of its key changes", async () => {
    const withType = (status: "S" | "N") => ({
      AttributeDefinitions: types({ id: "S", status }),
      GlobalSecondaryIndexes: [index("status")],
    });
    await deploy(withType("S"));
    await expect(deploy(withType("N"))).resolves.toBe("update");
    expect(writes()).toHaveLength(2);
    expect(only().live.AttributeDefinitions).toContainEqual({
      AttributeName: "status",
      AttributeType: "N",
    });

    // The same difference, made outside Notation.
    only().live.AttributeDefinitions = types({ id: "S", status: "S" });
    await expect(deploy(withType("N"))).resolves.toBe("drift-update");
    expect(writes()).toHaveLength(2);
  });

  it("ignores the order of indexes and of projected attributes", async () => {
    const include = (NonKeyAttributes: string[]) => ({
      ...index("a"),
      Projection: { ProjectionType: "INCLUDE" as const, NonKeyAttributes },
    });
    const config = {
      AttributeDefinitions: types({ id: "S", a: "S", b: "S" }),
      GlobalSecondaryIndexes: [include(["x", "y"]), index("b")],
    };
    await deploy(config);
    only().live.GlobalSecondaryIndexes = [index("b"), include(["y", "x"])].map(
      (entry) => newIndex(entry, "ACTIVE"),
    );
    await expect(deploy(config)).resolves.toBe("noop");
  });

  it("deletes an index that was added outside Notation only if config has set the indexes before", async () => {
    await deploy();
    const outside = newIndex(index("other"), "ACTIVE");
    only().live.AttributeDefinitions = types({ id: "S", other: "S" });
    only().live.GlobalSecondaryIndexes = [outside];
    const config = {
      AttributeDefinitions: types({ id: "S", a: "S" }),
      GlobalSecondaryIndexes: [index("a")],
    };
    await expect(deploy(config)).rejects.toThrow("has the index by-other");
    expect(writes()).toEqual([]);

    only().live.GlobalSecondaryIndexes = [];
    await deploy(config);
    only().live.GlobalSecondaryIndexes.push(outside);
    only().live.AttributeDefinitions.push(...types({ other: "S" }));
    await expect(deploy(config)).resolves.toBe("drift-update");
    expect(
      only().live.GlobalSecondaryIndexes.map((entry: any) => entry.IndexName),
    ).toEqual(["by-a"]);
  });

  const units = (capacity: number) => ({
    ReadCapacityUnits: capacity,
    WriteCapacityUnits: capacity,
  });
  const provisioned = (table: number, status: number): Partial<Config> => ({
    AttributeDefinitions: types({ id: "S", status: "S" }),
    BillingMode: "PROVISIONED",
    ProvisionedThroughput: units(table),
    GlobalSecondaryIndexes: [
      { ...index("status"), ProvisionedThroughput: units(status) },
    ],
  });

  it("sends the capacity of each index with a switch to provisioned", async () => {
    await deploy({
      AttributeDefinitions: types({ id: "S", status: "S", old: "S" }),
      GlobalSecondaryIndexes: [index("status"), index("old")],
    });
    await deploy(provisioned(2, 3));
    expect(writes().slice(1)).toEqual([
      [
        "updateTable",
        {
          BillingMode: "PROVISIONED",
          ProvisionedThroughput: units(2),
          GlobalSecondaryIndexUpdates: [
            {
              Update: {
                IndexName: "by-status",
                ProvisionedThroughput: units(3),
              },
            },
          ],
        },
      ],
    ]);

    // Auto scaling changes capacity, so that isn't drift.
    only().live.ProvisionedThroughput = units(50);
    only().live.GlobalSecondaryIndexes[0].ProvisionedThroughput = units(60);
    await expect(deploy(provisioned(2, 3))).resolves.toBe("noop");

    await deploy(provisioned(4, 5));
    expect(only().live.ProvisionedThroughput).toEqual(units(4));
    expect(only().live.GlobalSecondaryIndexes[0]).toMatchObject({
      ProvisionedThroughput: units(5),
    });
  });

  describe("when auto scaling raised the capacity of an index", () => {
    const withIndexes = (capacities: Record<string, number>) => ({
      AttributeDefinitions: types({
        id: "S",
        ...Object.fromEntries(
          Object.keys(capacities).map((name) => [name, "S" as const]),
        ),
      }),
      BillingMode: "PROVISIONED" as const,
      ProvisionedThroughput: units(2),
      GlobalSecondaryIndexes: Object.entries(capacities).map(
        ([name, capacity]) => ({
          ...index(name),
          ProvisionedThroughput: units(capacity),
        }),
      ),
    });
    /** The index updates that the last run sent, in order. */
    const indexUpdates = () =>
      writes().flatMap(([, input]: any) => input.GlobalSecondaryIndexUpdates);
    const capacityOf = (name: string) =>
      only().live.GlobalSecondaryIndexes.find(
        (entry: any) => entry.IndexName === `by-${name}`,
      ).ProvisionedThroughput;

    beforeEach(async () => {
      await deploy(withIndexes({ a: 3 }));
      only().live.GlobalSecondaryIndexes[0].ProvisionedThroughput = units(60);
    });

    it("keeps it while config adds and removes another index", async () => {
      const both = withIndexes({ a: 3, b: 4 });
      await deploy(both);
      expect(indexUpdates()).toEqual([
        { Create: both.GlobalSecondaryIndexes[1] },
      ]);
      await deploy(withIndexes({ a: 3 }));
      expect(indexUpdates()).toEqual([{ Delete: { IndexName: "by-b" } }]);
      expect(capacityOf("a")).toEqual(units(60));
    });

    it("keeps it while deploy deletes an index that was added outside Notation", async () => {
      only().live.GlobalSecondaryIndexes.push(
        newIndex(withIndexes({ b: 4 }).GlobalSecondaryIndexes[0], "ACTIVE"),
      );
      only().live.AttributeDefinitions.push(...types({ b: "S" }));
      await expect(deploy(withIndexes({ a: 3 }))).resolves.toBe("drift-update");
      expect(indexUpdates()).toEqual([{ Delete: { IndexName: "by-b" } }]);
      expect(capacityOf("a")).toEqual(units(60));
    });

    it("changes only the index whose capacity changes in config, also after a failed deploy", async () => {
      await deploy(withIndexes({ a: 3, b: 4 }));
      const changed = withIndexes({ a: 3, b: 5 });
      intercept.updateTable = () => {
        throw invalid("Try later");
      };
      await expect(deploy(changed)).rejects.toThrow("Try later");
      intercept = {};
      await deploy(changed);
      expect(indexUpdates()).toEqual([
        {
          Update: { IndexName: "by-b", ProvisionedThroughput: units(5) },
        },
      ]);
      expect(capacityOf("a")).toEqual(units(60));
    });
  });

  it("refuses the switch when it doesn't know the capacity of an index", async () => {
    await deploy();
    only().live.GlobalSecondaryIndexes = [newIndex(index("id"), "ACTIVE")];
    await expect(
      deploy({ BillingMode: "PROVISIONED", ProvisionedThroughput: units(1) }),
    ).rejects.toThrow("needs the capacity of its index by-id");
    expect(writes()).toEqual([]);
  });
});

describe("ownership and loss", () => {
  it("doesn't take over or delete a table that already has the name", async () => {
    intercept.createTable = (input) => {
      answers.createTable!(input);
      throw refusal(
        "CreateTable",
        "ResourceInUseException",
        "Table already exists",
        "already exists",
      );
    };
    await expect(deploy()).rejects.toThrow("already exists");
    finishChanges();
    await expect(deploy()).rejects.toThrow("already exists");
    expect(writes()).toEqual([]);
    await expect(run("destroy", base)).rejects.toThrow("Cannot confirm");
    expect(writes()).toEqual([]);
    expect(only().live.TableStatus).toBe("ACTIVE");
  });

  it("keeps a table whose create lost its reply until someone deletes it", async () => {
    intercept.createTable = (input) => {
      answers.createTable!(input);
      throw new AwsNetworkError({
        service: "dynamodb",
        call: "CreateTable",
        message: "socket hang up",
      });
    };
    await expect(deploy()).rejects.toThrow("socket hang up");
    intercept = {};
    finishChanges();
    await expect(deploy()).rejects.toThrow("already exists");
    await expect(run("destroy", base)).rejects.toThrow("Cannot confirm");

    tables.clear();
    await deploy();
    await run("destroy", base);
    expect(tables.size).toBe(0);
  });

  it("reports a new table whose settings failed, and doesn't delete it", async () => {
    intercept.updateTimeToLive = () => {
      throw refusal(
        "UpdateTimeToLive",
        "AccessDeniedException",
        "not authorized",
        "permission",
      );
    };
    const config = {
      TimeToLiveSpecification: { Enabled: true, AttributeName: "expiresAt" },
    } as const;
    await expect(deploy(config)).rejects.toThrow(
      /Deploy created the table .* not authorized/,
    );
    await expect(run("destroy", { ...base, ...config })).rejects.toThrow(
      "Cannot confirm",
    );
  });

  it("waits for a new table that DynamoDB doesn't show yet", async () => {
    let missing = 0;
    intercept.createTable = () => {
      missing = 2;
    };
    intercept.describeTable = () => {
      if (missing-- > 0) find("missing");
    };
    await deploy();
    expect(only().live.TableStatus).toBe("ACTIVE");
  });

  it("doesn't delete a table with deletion protection", async () => {
    const config = { DeletionProtectionEnabled: true };
    await deploy(config);
    await expect(run("deploy")).rejects.toThrow("has deletion protection");
    await expect(
      deploy({
        AttributeDefinitions: types({ other: "S" }),
        KeySchema: hash("other"),
      }),
    ).rejects.toThrow("has deletion protection");
    expect(writes()).toEqual([]);
    await expect(run("destroy", { ...base, ...config })).rejects.toThrow(
      "set DeletionProtectionEnabled to false and deploy",
    );
    expect(only().live.TableStatus).toBe("ACTIVE");
  });

  it.each<[string, Partial<Config>, string]>([
    [
      "a new key",
      {
        AttributeDefinitions: types({ other: "S" }),
        KeySchema: hash("other"),
      },
      "deletes it with its items",
    ],
    [
      "another type of the key",
      { AttributeDefinitions: types({ id: "N" }) },
      "can't change from S to N",
    ],
    [
      "another expiry attribute",
      { TimeToLiveSpecification: { Enabled: true, AttributeName: "other" } },
      "in one deploy",
    ],
    [
      "recovery left out",
      { PointInTimeRecoverySpecification: undefined },
      "lose the history",
    ],
  ])("refuses %s", async (_name, changes, message) => {
    const config: Partial<Config> = {
      TimeToLiveSpecification: { Enabled: true, AttributeName: "expiresAt" },
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
    };
    await deploy(config);
    await expect(deploy({ ...config, ...changes })).rejects.toThrow(message);
    expect(writes()).toEqual([]);
  });

  it("turns recovery off when config says so", async () => {
    await deploy({
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
    });
    await deploy({
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: false },
    });
    expect(only().recovery).toBeUndefined();
  });
});

it.each<[Partial<Config>, string]>([
  [{ AttributeDefinitions: [] }, "needs the type of id"],
  [{ AttributeDefinitions: types({ id: "S", x: "S" }) }, "Remove x"],
  [
    { GlobalSecondaryIndexes: [index("id"), index("id")] },
    "Two indexes have the name by-id",
  ],
  [{ BillingMode: "PROVISIONED" }, "The table needs ProvisionedThroughput"],
  [
    {
      GlobalSecondaryIndexes: [
        {
          ...index("id"),
          ProvisionedThroughput: {
            ReadCapacityUnits: 1,
            WriteCapacityUnits: 1,
          },
        },
      ],
    },
    "The index by-id can't have ProvisionedThroughput",
  ],
])("refuses the config %j", async (changes, message) => {
  await expect(deploy(changes)).rejects.toThrow(message);
  expect(calls).toEqual([]);
});

describe("settle", () => {
  it("sends a change once while reads return the old table, also in a later attempt", async () => {
    const send = vi.fn(async () => {});
    let applied = false;
    const next = async () =>
      applied ? undefined : { id: "change", waitingFor: "Waiting", send };

    const pending = await settle(next, undefined).catch((error) => error);
    expect(ResourceOperationPendingError.is(pending)).toBe(true);
    expect(pending.callbackContext).toEqual({ Sent: ["change"] });

    const failed = await settle(
      async () => {
        throw refusal("DescribeTable", "InternalServerError", "Busy", "retry");
      },
      pending.callbackContext,
      { created: true },
    ).catch((error) => error);
    expect(failed.callbackContext).toEqual({
      Created: true,
      Sent: ["change"],
    });

    clock.tick = () => {
      applied = true;
    };
    await settle(next, failed.callbackContext);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
