import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DynamoDBContributorInsights,
  DynamoDBGlobalTable,
  DynamoDBKinesisStreamingDestination,
  DynamoDBResourcePolicy,
  Table,
} from "src/resources/dynamodb";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const TableName = "shop-orders";
const ResourceArn = `arn:aws:dynamodb:us-west-2:123456789012:table/${TableName}`;
const streamOf = (name: string) =>
  `arn:aws:kinesis:us-west-2:123456789012:stream/${name}`;
const StreamArn = streamOf("orders");

type Destination = {
  StreamArn: string;
  DestinationStatus: string;
  DestinationStatusDescription?: string;
  ApproximateCreationDateTimePrecision?: string;
};
type Insights = {
  ContributorInsightsStatus: string;
  ContributorInsightsMode?: string;
  FailureException?: object;
};

let table: {
  policy?: string;
  destinations: Destination[];
  insights: Map<string, Insights>;
  replicas?: Map<string, string>;
};
let exists: boolean;
/** Errors that a call throws before it does anything, one for each attempt. */
let refusals: Record<string, Error[]>;
/** Errors that a call throws after it took effect. */
let lost: Record<string, Error[]>;
/** What ends the change that runs, at the second read after the call. */
let changes: { reads: number; finish: () => void }[];
let fake: ReturnType<typeof fakeDeploys>;

const found = () => {
  if (!exists) throw awsError("ResourceNotFoundException");
  return table;
};
const later = (finish: () => void) => changes.push({ reads: 2, finish });
const settle = () => {
  changes = changes.filter((change) => {
    if (--change.reads > 0) return true;
    change.finish();
    return false;
  });
};
const replicas = () => {
  if (!table.replicas) throw awsError("GlobalTableNotFoundException");
  return table.replicas;
};
const addReplica = (region: string) => {
  table.replicas ??= new Map();
  table.replicas.set(region, "CREATING");
  later(() => table.replicas!.set(region, "ACTIVE"));
};
const notReady = (reason: string) =>
  awsError(
    "ValidationException",
    `Table is not in a valid state to enable Kinesis Streaming Destination: ${reason}`,
  );

const answers: Record<string, (input: any) => unknown> = {
  DescribeTable: () => {
    found();
    return {
      Table: { TableName, TableArn: ResourceArn, TableStatus: "ACTIVE" },
    };
  },
  CreateTable: () => void (exists = true),
  DeleteTable: () => void (exists = false),
  ListTagsOfResource: () => ({ Tags: [] }),

  GetResourcePolicy() {
    const { policy } = found();
    if (!policy) throw awsError("PolicyNotFoundException");
    return { Policy: policy, RevisionId: "1" };
  },
  PutResourcePolicy({ Policy, ExpectedRevisionId }) {
    if (ExpectedRevisionId === "NO_POLICY" && found().policy) {
      throw awsError("PolicyNotFoundException");
    }
    found().policy = Policy;
  },
  DeleteResourcePolicy() {
    found().policy = undefined;
  },

  DescribeKinesisStreamingDestination() {
    settle();
    return { TableName, KinesisDataStreamDestinations: found().destinations };
  },
  EnableKinesisStreamingDestination({
    StreamArn: arn,
    EnableKinesisStreamingConfiguration: config,
  }) {
    const { destinations } = found();
    const entry: Destination = {
      StreamArn: arn,
      DestinationStatus: "ENABLING",
      ...config,
    };
    table.destinations = [
      ...destinations.filter((other) => other.StreamArn !== arn),
      entry,
    ];
    later(() => {
      const missing = arn.endsWith("missing");
      entry.DestinationStatus = missing ? "ENABLE_FAILED" : "ACTIVE";
      if (missing) {
        entry.DestinationStatusDescription =
          "User does not have a permission to use kinesis stream";
      }
    });
  },
  UpdateKinesisStreamingDestination({
    StreamArn: arn,
    UpdateKinesisStreamingConfiguration: config,
  }) {
    const entry = found().destinations.find(
      (other) => other.StreamArn === arn,
    )!;
    if (entry.DestinationStatus !== "ACTIVE") throw notReady("UPDATING");
    entry.DestinationStatus = "UPDATING";
    later(() => Object.assign(entry, config, { DestinationStatus: "ACTIVE" }));
  },
  DisableKinesisStreamingDestination({ StreamArn: arn }) {
    const entry = found().destinations.find(
      (other) => other.StreamArn === arn,
    )!;
    if (entry.DestinationStatus !== "ACTIVE") throw notReady("DISABLING");
    entry.DestinationStatus = "DISABLING";
    later(() => {
      entry.DestinationStatus = "DISABLED";
      delete entry.ApproximateCreationDateTimePrecision;
    });
  },

  DescribeContributorInsights({ IndexName }) {
    settle();
    return {
      TableName,
      IndexName,
      ...(found().insights.get(IndexName ?? "") ?? {
        ContributorInsightsStatus: "DISABLED",
      }),
    };
  },
  UpdateContributorInsights({
    IndexName = "",
    ContributorInsightsAction: action,
    ContributorInsightsMode: mode = "ACCESSED_AND_THROTTLED_KEYS",
  }) {
    const on = action === "ENABLE";
    const entry: Insights = {
      ContributorInsightsStatus: on ? "ENABLING" : "DISABLING",
      ContributorInsightsMode: on
        ? mode
        : found().insights.get(IndexName)?.ContributorInsightsMode,
    };
    found().insights.set(IndexName, entry);
    later(() => {
      entry.ContributorInsightsStatus = on ? "ENABLED" : "DISABLED";
    });
  },

  DescribeGlobalTable({ GlobalTableName }) {
    settle();
    return {
      GlobalTableDescription: {
        GlobalTableName,
        GlobalTableArn: `arn:aws:dynamodb::123456789012:global-table/${GlobalTableName}`,
        GlobalTableStatus: "ACTIVE",
        ReplicationGroup: [...replicas()].map(
          ([RegionName, ReplicaStatus]) => ({ RegionName, ReplicaStatus }),
        ),
      },
    };
  },
  CreateGlobalTable({ ReplicationGroup }) {
    for (const { RegionName } of ReplicationGroup) addReplica(RegionName);
  },
  UpdateGlobalTable({ ReplicaUpdates }) {
    for (const { Create } of ReplicaUpdates) addReplica(Create.RegionName);
  },
};

beforeEach(() => {
  exists = true;
  table = { destinations: [], insights: new Map() };
  refusals = {};
  lost = {};
  changes = [];
  fake = fakeDeploys(
    sdkClient("dynamodb", "DynamoDBClient"),
    [
      DynamoDBContributorInsights,
      DynamoDBGlobalTable,
      DynamoDBKinesisStreamingDestination,
      DynamoDBResourcePolicy,
      Table,
    ],
    Object.fromEntries(
      Object.entries(answers).map(([call, answer]) => [
        call,
        (input: any) => {
          const refused = refusals[call]?.shift();
          if (refused) throw refused;
          const result = answer(input);
          const error = lost[call]?.shift();
          if (error) throw error;
          return result;
        },
      ]),
    ),
  );
});
afterEach(() => fake.restore());

const writes = () => fake.takeWrites().map(([call]) => call);
const serverError = () => awsError("InternalServerError", "lost", 500);

describe("DynamoDBResourcePolicy", () => {
  const allow = (AWS: string) => ({
    Version: "2012-10-17" as const,
    Statement: [
      {
        Effect: "Allow" as const,
        Principal: { AWS },
        Action: ["dynamodb:GetItem"],
        Resource: ResourceArn,
      },
    ],
  });
  const ours = allow("123456789012");
  const deploy = (arn = ResourceArn) =>
    fake.deploy(() => {
      new DynamoDBResourcePolicy("policy", {
        config: { ResourceArn: arn, Policy: ours },
      });
    });

  it("repairs drift, but ignores another form of the same policy", async () => {
    await deploy();
    const [[, input] = []] = fake.takeWrites();
    expect(input).toMatchObject({
      ResourceArn,
      ExpectedRevisionId: "NO_POLICY",
    });
    expect(JSON.parse(input!.Policy)).toEqual(ours);
    // DynamoDB returns one value in place of a list, and the root's ARN.
    table.policy = JSON.stringify({
      Version: "2012-10-17",
      Statement: {
        Effect: "Allow",
        Principal: { AWS: "arn:aws:iam::123456789012:root" },
        Action: "dynamodb:GetItem",
        Resource: ResourceArn,
      },
    });
    await deploy();
    expect(writes()).toEqual([]);
    table.policy = JSON.stringify(allow("999999999999"));
    await deploy();
    expect(JSON.parse(table.policy!)).toEqual(ours);
    await fake.destroy();
    expect(table.policy).toBeUndefined();
  });

  it("refuses a policy that exists, and keeps it", async () => {
    const theirs = JSON.stringify(allow("999999999999"));
    table.policy = theirs;
    await expect(deploy()).rejects.toThrow("already has a policy");
    await fake.destroy();
    expect(writes()).toEqual([]);
    expect(table.policy).toBe(theirs);
  });

  it("doesn't overwrite a policy that a read doesn't show yet", async () => {
    const theirs = JSON.stringify(allow("999999999999"));
    table.policy = theirs;
    refusals.GetResourcePolicy = [awsError("PolicyNotFoundException")];
    await expect(deploy()).rejects.toThrow("already has a policy");
    await expect(fake.destroy()).rejects.toThrow("Cannot confirm");
    expect(table.policy).toBe(theirs);
  });

  it("doesn't take over the policy of an interrupted create", async () => {
    // The SDK can try a lost request again itself.
    lost.PutResourcePolicy = [serverError(), serverError(), serverError()];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow();
    expect(writes()).toEqual(["PutResourcePolicy"]);
  });

  it("tries again while DynamoDB still applies the change before", async () => {
    await deploy();
    refusals.DeleteResourcePolicy = [awsError("ResourceInUseException")];
    await fake.destroy();
    expect(table.policy).toBeUndefined();
  });

  it("counts as gone when the stream is gone", async () => {
    await deploy(`${ResourceArn}/stream/2027-01-02T00:00:00.000`);
    exists = false;
    await fake.destroy();
  });

  it("refuses the ARN of an index", async () => {
    await expect(deploy(`${ResourceArn}/index/by-date`)).rejects.toThrow(
      "Expected the ARN of a table or of a stream",
    );
    expect(writes()).toEqual([]);
  });
});

describe("DynamoDBKinesisStreamingDestination", () => {
  type Precision = "MILLISECOND" | "MICROSECOND";
  const deploy = (precision?: Precision, arn = StreamArn) =>
    fake.deploy(() => {
      new DynamoDBKinesisStreamingDestination("changes", {
        config: {
          TableName,
          StreamArn: arn,
          ...(precision && {
            ApproximateCreationDateTimePrecision: precision,
          }),
        },
      });
    });
  const live = () => table.destinations.at(-1)!;

  it("waits for each change, and makes only those that are needed", async () => {
    await deploy();
    expect(live().DestinationStatus).toBe("ACTIVE");
    delete live().ApproximateCreationDateTimePrecision;
    await deploy();
    await deploy("MICROSECOND");
    expect(live()).toMatchObject({
      DestinationStatus: "ACTIVE",
      ApproximateCreationDateTimePrecision: "MICROSECOND",
    });
    await fake.destroy();
    expect(live().DestinationStatus).toBe("DISABLED");
    expect(writes()).toEqual([
      "EnableKinesisStreamingDestination",
      "UpdateKinesisStreamingDestination",
      "DisableKinesisStreamingDestination",
    ]);
  });

  it("enables a destination again that someone disabled", async () => {
    await deploy("MICROSECOND");
    live().DestinationStatus = "DISABLED";
    await deploy("MICROSECOND");
    expect(live()).toMatchObject({
      DestinationStatus: "ACTIVE",
      ApproximateCreationDateTimePrecision: "MICROSECOND",
    });
  });

  it("reports why it failed, and tries again with the next deploy", async () => {
    const missing = streamOf("missing");
    await expect(deploy(undefined, missing)).rejects.toThrow(
      "User does not have a permission",
    );
    await expect(deploy(undefined, missing)).rejects.toThrow(
      "User does not have a permission",
    );
    expect(writes()).toEqual([
      "EnableKinesisStreamingDestination",
      "EnableKinesisStreamingDestination",
    ]);
    await fake.destroy();
    expect(writes()).toEqual([]);
  });

  it.each([
    [StreamArn, "can't confirm that this deployment"],
    [streamOf("other"), "DynamoDB allows one stream"],
  ])("refuses a table that sends to %s", async (arn, message) => {
    table.destinations = [{ StreamArn: arn, DestinationStatus: "ACTIVE" }];
    await expect(deploy()).rejects.toThrow(message);
    await fake.destroy();
    expect(writes()).toEqual([]);
  });

  it("refuses another stream, and keeps the one that it has", async () => {
    await deploy();
    fake.takeWrites();
    await expect(deploy(undefined, streamOf("new"))).rejects.toThrow(
      "sends its changes to one stream at a time",
    );
    expect(writes()).toEqual([]);
  });

  it("doesn't wait a day for the limit on changes", async () => {
    await deploy();
    refusals.UpdateKinesisStreamingDestination = [
      awsError(
        "LimitExceededException",
        "Limit exceeded on updates to timestamp precision on Kinesis Streaming Destination: 3",
      ),
    ];
    await expect(deploy("MICROSECOND")).rejects.toThrow("three changes");
    await deploy("MICROSECOND");
    expect(live().ApproximateCreationDateTimePrecision).toBe("MICROSECOND");
  });

  it("disables a destination whose first answer is lost", async () => {
    await deploy();
    // The fake refuses the request that the SDK sends again.
    lost.DisableKinesisStreamingDestination = [notReady("DISABLING")];
    await fake.destroy();
    expect(live().DestinationStatus).toBe("DISABLED");
  });

  it("counts as gone when the table is gone", async () => {
    await deploy();
    exists = false;
    await fake.destroy();
  });
});

describe("DynamoDBContributorInsights", () => {
  type Mode = "ACCESSED_AND_THROTTLED_KEYS" | "THROTTLED_KEYS";
  const deploy = (mode?: Mode, IndexName?: string) =>
    fake.deploy(() => {
      new DynamoDBContributorInsights("insights", {
        config: {
          TableName,
          ...(IndexName && { IndexName }),
          ...(mode && { ContributorInsightsMode: mode }),
        },
      });
    });
  const live = (index = "") => table.insights.get(index)!;

  it("turns the setting on, changes its mode and turns it off", async () => {
    await deploy();
    await deploy();
    await deploy("THROTTLED_KEYS");
    expect(live()).toMatchObject({
      ContributorInsightsStatus: "ENABLED",
      ContributorInsightsMode: "THROTTLED_KEYS",
    });
    await fake.destroy();
    expect(live().ContributorInsightsStatus).toBe("DISABLED");
    expect(
      fake.takeWrites().map(([, input]) => input.ContributorInsightsMode),
    ).toEqual(["ACCESSED_AND_THROTTLED_KEYS", "THROTTLED_KEYS", undefined]);
  });

  it("changes only the index that config names", async () => {
    table.insights.set("", { ContributorInsightsStatus: "ENABLED" });
    await deploy(undefined, "by-date");
    await fake.destroy();
    expect(live("by-date").ContributorInsightsStatus).toBe("DISABLED");
    expect(live().ContributorInsightsStatus).toBe("ENABLED");
  });

  it("refuses a setting that is on, and leaves it on", async () => {
    table.insights.set("", { ContributorInsightsStatus: "ENABLED" });
    await expect(deploy()).rejects.toThrow("is already on");
    await fake.destroy();
    expect(writes()).toEqual([]);
  });

  it("turns a setting on again that someone turned off", async () => {
    await deploy();
    live().ContributorInsightsStatus = "DISABLED";
    await deploy();
    expect(live().ContributorInsightsStatus).toBe("ENABLED");
  });

  it("reports a failure, and tries again with the next deploy", async () => {
    const update = () =>
      later(() => {
        Object.assign(live(), {
          ContributorInsightsStatus: "FAILED",
          FailureException: {
            ExceptionName: "LimitExceeded",
            ExceptionDescription: "Too many rules.",
          },
        });
      });
    const deploying = deploy();
    update();
    await expect(deploying).rejects.toThrow("LimitExceeded: Too many rules.");
    await deploy();
    expect(live().ContributorInsightsStatus).toBe("ENABLED");
  });

  it("doesn't take over the setting of an interrupted create", async () => {
    lost.UpdateContributorInsights = [
      serverError(),
      serverError(),
      serverError(),
    ];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow();
    expect(writes()).toEqual(["UpdateContributorInsights"]);
  });
});

describe("DynamoDBGlobalTable", () => {
  const deploy = (...regions: string[]) =>
    fake.deploy(() => {
      new DynamoDBGlobalTable("global", {
        config: {
          GlobalTableName: TableName,
          ReplicationGroup: regions.map((RegionName) => ({ RegionName })),
        },
      });
    });
  const regions = () => [...(table.replicas?.keys() ?? [])];

  it("adds replicas, and never removes one", async () => {
    await deploy("us-west-2", "eu-west-1");
    await deploy("eu-west-1", "us-west-2");
    expect(writes()).toEqual(["CreateGlobalTable"]);
    await deploy("us-west-2", "eu-west-1", "eu-west-2");
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateGlobalTable",
        {
          GlobalTableName: TableName,
          ReplicaUpdates: [{ Create: { RegionName: "eu-west-2" } }],
        },
      ],
    ]);
    await expect(deploy("us-west-2", "eu-west-2")).rejects.toThrow(
      "doesn't remove the replica in eu-west-1",
    );
    expect(writes()).toEqual([]);
    expect(regions()).toEqual(["us-west-2", "eu-west-1", "eu-west-2"]);
  });

  it("lets go of a region whose replica someone removed", async () => {
    await deploy("us-west-2", "eu-west-1", "eu-west-2");
    fake.takeWrites();
    table.replicas!.delete("eu-west-1");
    await expect(deploy("us-west-2")).rejects.toThrow(
      "doesn't remove the replica in eu-west-2",
    );
    await deploy("us-west-2", "eu-west-2");
    await deploy("us-west-2", "eu-west-2");
    expect(writes()).toEqual([]);
    expect(regions()).toEqual(["us-west-2", "eu-west-2"]);
    // State no longer has the region, so a new replica there isn't Notation's.
    table.replicas!.set("eu-west-1", "ACTIVE");
    await deploy("us-west-2", "eu-west-2");
    expect(writes()).toEqual([]);
  });

  it("keeps refusing a live region, and adds none in the same deploy", async () => {
    await deploy("us-west-2", "eu-west-1");
    fake.takeWrites();
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(deploy("us-west-2", "eu-west-2")).rejects.toThrow(
        "doesn't remove the replica in eu-west-1",
      );
    }
    await deploy("us-west-2", "eu-west-1");
    expect(writes()).toEqual([]);
    expect(regions()).toEqual(["us-west-2", "eu-west-1"]);
  });

  it("waits for a replica that is being removed", async () => {
    await deploy("us-west-2", "eu-west-1");
    fake.takeWrites();
    table.replicas!.set("eu-west-1", "DELETING");
    later(() => table.replicas!.delete("eu-west-1"));
    await deploy("us-west-2");
    expect(writes()).toEqual([]);
    expect(regions()).toEqual(["us-west-2"]);
  });

  it("refuses to delete a global table until its replicas are gone", async () => {
    await deploy("us-west-2", "eu-west-1");
    fake.takeWrites();
    await expect(fake.destroy()).rejects.toThrow(
      "Notation doesn't remove replicas",
    );
    expect(regions()).toHaveLength(2);
    table.replicas = undefined;
    await fake.destroy();
    expect(writes()).toEqual([]);
  });

  it("keeps the table of a replica that it can't remove", async () => {
    exists = false;
    await fake.deploy(() => {
      const orders = new Table("orders", {
        config: {
          AttributeDefinitions: [{ AttributeName: "id", AttributeType: "S" }],
          KeySchema: [{ AttributeName: "id", KeyType: "HASH" }],
          BillingMode: "PAY_PER_REQUEST",
        },
      });
      new DynamoDBGlobalTable("global", {
        config: {
          GlobalTableName: orders.outputRef("TableName"),
          ReplicationGroup: [{ RegionName: "us-west-2" }],
        },
      });
    });
    expect(writes()).toEqual(["CreateTable", "CreateGlobalTable"]);
    await expect(fake.destroy()).rejects.toThrow(
      "Notation doesn't remove replicas",
    );
    expect(writes()).toEqual([]);
    expect(exists).toBe(true);
  });

  it("leaves a replica alone that someone else added", async () => {
    await deploy("us-west-2");
    table.replicas!.set("eu-west-1", "ACTIVE");
    fake.takeWrites();
    await deploy("us-west-2");
    expect(writes()).toEqual([]);
    expect(regions()).toEqual(["us-west-2", "eu-west-1"]);
  });

  it("refuses a global table that exists", async () => {
    table.replicas = new Map([["us-west-2", "ACTIVE"]]);
    await expect(deploy("us-west-2")).rejects.toThrow("already exists");
    await fake.destroy();
    expect(writes()).toEqual([]);
  });

  it("says what to use if AWS refuses the version", async () => {
    refusals.CreateGlobalTable = [
      awsError(
        "ValidationException",
        "One or more parameter values were invalid: DynamoDB global tables version 2017.11.29 is not supported. We recommend using DynamoDB global tables version 2019.11.21, instead of version 2017.11.29 (Legacy).",
      ),
    ];
    await expect(deploy("us-west-2")).rejects.toThrow(
      "AWS doesn't let this account use",
    );
  });
});
