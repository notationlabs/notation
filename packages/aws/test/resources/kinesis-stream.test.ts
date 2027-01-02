import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  KinesisStream,
  type KinesisStreamCreateParams,
} from "src/resources/kinesis";
import { kinesisClient } from "src/resources/kinesis/client";
import { awsError, fakeDeploys, lostReply } from "./fake-deploys";

// Kinesis has no live test, because a stream costs money while it is idle. The
// fake does what the blueprint says: it takes a change only for an active
// stream, and is busy for a while after each one.

vi.mock("src/resources/utils/wait", async (original) => {
  const wait = await original<typeof import("src/resources/utils/wait")>();
  return {
    ...wait,
    waiting: (...args: Parameters<typeof wait.waiting>) =>
      Object.assign(wait.waiting(...args), { retryAfterMs: 1 }),
  };
});

let streams: Map<string, any>;

const fail = (call: string, code: string, kind: any) => {
  throw awsError("kinesis", call, code, kind);
};
const arnOf = (name: string) =>
  `arn:aws:kinesis:us-west-2:123456789012:stream/${name}`;

function find({ StreamName, StreamARN, ResourceARN }: any) {
  const name = StreamName ?? (StreamARN ?? ResourceARN).split("/")[1];
  return (
    streams.get(name) ??
    fail("DescribeStreamSummary", "ResourceNotFoundException", "not found")
  );
}

const change = (apply: (stream: any, input: any) => void) => (input: any) => {
  const stream = find(input);
  if (stream.StreamStatus !== "ACTIVE") {
    fail("Update", "ResourceInUseException", "refused");
  }
  apply(stream, input);
  stream.StreamStatus = "UPDATING";
};

const kinesis = fakeDeploys(KinesisStream, kinesisClient, {
  describeStreamSummary(input) {
    const stream = find(input);
    const { Tags: _, ...StreamDescriptionSummary } = structuredClone(stream);
    // The next read finds the change finished.
    if (stream.StreamStatus === "DELETING") streams.delete(input.StreamName);
    else stream.StreamStatus = "ACTIVE";
    return { StreamDescriptionSummary };
  },
  createStream({ StreamName, ShardCount = 4, Tags = {}, ...settings }) {
    if (streams.has(StreamName)) {
      fail("CreateStream", "ResourceInUseException", "refused");
    }
    streams.set(StreamName, {
      ...settings,
      StreamARN: arnOf(StreamName),
      StreamStatus: "CREATING",
      RetentionPeriodHours: 24,
      EncryptionType: "NONE",
      EnhancedMonitoring: [{ ShardLevelMetrics: [] }],
      OpenShardCount: ShardCount,
      Tags,
    });
  },
  updateStreamMode: change((stream, { StreamModeDetails }) => {
    stream.StreamModeDetails = StreamModeDetails;
  }),
  updateShardCount: change((stream, { TargetShardCount }) => {
    stream.OpenShardCount = TargetShardCount;
  }),
  increaseStreamRetentionPeriod: change((stream, input) => {
    stream.RetentionPeriodHours = input.RetentionPeriodHours;
  }),
  decreaseStreamRetentionPeriod: change((stream, input) => {
    stream.RetentionPeriodHours = input.RetentionPeriodHours;
  }),
  startStreamEncryption: change((stream, { KeyId }) => {
    stream.EncryptionType = "KMS";
    stream.KeyId = `arn:aws:kms:us-west-2:123456789012:${KeyId}`;
  }),
  stopStreamEncryption: change((stream) => {
    stream.EncryptionType = "NONE";
    delete stream.KeyId;
  }),
  enableEnhancedMonitoring: change((stream, { ShardLevelMetrics }) => {
    stream.EnhancedMonitoring[0].ShardLevelMetrics.push(...ShardLevelMetrics);
  }),
  disableEnhancedMonitoring: change((stream, { ShardLevelMetrics }) => {
    const [entry] = stream.EnhancedMonitoring;
    entry.ShardLevelMetrics = entry.ShardLevelMetrics.filter(
      (name: string) => !ShardLevelMetrics.includes(name),
    );
  }),
  updateMaxRecordSize: change((stream, { MaxRecordSizeInKiB }) => {
    stream.MaxRecordSizeInKiB = MaxRecordSizeInKiB;
  }),
  updateStreamRecordDistributionStrategy: change((stream, input) => {
    stream.RecordDistributionStrategy = input.RecordDistributionStrategy;
  }),
  listTagsForResource: (input) => ({
    Tags: Object.entries(find(input).Tags).map(([Key, Value]) => ({
      Key,
      Value,
    })),
  }),
  tagResource(input) {
    Object.assign(find(input).Tags, input.Tags);
  },
  untagResource(input) {
    for (const key of input.TagKeys) delete find(input).Tags[key];
  },
  deleteStream(input) {
    find(input).StreamStatus = "DELETING";
  },
});

beforeEach(() => {
  streams = new Map();
});

const StreamName = "orders";
const base: KinesisStreamCreateParams = {
  StreamName,
  StreamModeDetails: { StreamMode: "ON_DEMAND" },
};
const provisioned: KinesisStreamCreateParams = {
  StreamName,
  StreamModeDetails: { StreamMode: "PROVISIONED" },
  ShardCount: 2,
};
const live = () => streams.get(StreamName);
const methods = () => kinesis.writes().map(([method]) => method);

describe("settings", () => {
  const everything: KinesisStreamCreateParams = {
    ...base,
    RetentionPeriodHours: 48,
    EncryptionType: "KMS",
    KeyId: "alias/orders",
    ShardLevelMetrics: ["OutgoingBytes", "IncomingBytes"],
    MaxRecordSizeInKiB: 2_048,
    RecordDistributionStrategy: "AUTO",
    Tags: { team: "shop" },
  };

  it("makes one change at a time after the create, and then none", async () => {
    await kinesis.deploy(everything);
    expect(methods()).toEqual([
      "createStream",
      "increaseStreamRetentionPeriod",
      "startStreamEncryption",
      "enableEnhancedMonitoring",
    ]);
    expect(live()).toMatchObject({
      RetentionPeriodHours: 48,
      EncryptionType: "KMS",
      MaxRecordSizeInKiB: 2_048,
      RecordDistributionStrategy: "AUTO",
      Tags: { team: "shop" },
    });
    await expect(kinesis.deploy(everything)).resolves.toBe("noop");
  });

  it("puts back the defaults that lose nothing", async () => {
    await kinesis.deploy(everything);
    await kinesis.deploy({
      ...base,
      RetentionPeriodHours: 48,
      EncryptionType: "NONE",
      MaxRecordSizeInKiB: 2_048,
    });
    expect(kinesis.writes()).toEqual([
      [
        "stopStreamEncryption",
        {
          StreamName,
          EncryptionType: "KMS",
          KeyId: "arn:aws:kms:us-west-2:123456789012:alias/orders",
        },
      ],
      [
        "disableEnhancedMonitoring",
        { StreamName, ShardLevelMetrics: ["IncomingBytes", "OutgoingBytes"] },
      ],
      [
        "updateStreamRecordDistributionStrategy",
        {
          StreamARN: arnOf(StreamName),
          RecordDistributionStrategy: "USER_PARTITION_KEY",
        },
      ],
      ["untagResource", { ResourceARN: arnOf(StreamName), TagKeys: ["team"] }],
    ]);
  });

  it("sends a new key once", async () => {
    await kinesis.deploy(everything);
    const changed = { ...everything, KeyId: "alias/other" };
    await kinesis.deploy(changed);
    expect(methods()).toEqual(["startStreamEncryption"]);
    await expect(kinesis.deploy(changed)).resolves.toBe("noop");
  });

  it("changes the mode before the shards, and leaves the scaling of others alone", async () => {
    await kinesis.deploy(base);
    await kinesis.deploy(provisioned);
    expect(methods()).toEqual(["updateStreamMode", "updateShardCount"]);

    live().OpenShardCount = 8;
    await expect(kinesis.deploy(provisioned)).resolves.toBe("noop");
    await kinesis.deploy({ ...provisioned, Tags: { team: "shop" } });
    expect(methods()).toEqual(["tagResource"]);

    await kinesis.deploy(base);
    expect(methods()).toEqual(["updateStreamMode", "untagResource"]);
  });

  it("continues an update that stopped partway", async () => {
    await kinesis.deploy(base);
    kinesis.before.startStreamEncryption = () =>
      fail("StartStreamEncryption", "KMSDisabledException", "refused");
    const changed = {
      ...base,
      RetentionPeriodHours: 48,
      EncryptionType: "KMS" as const,
      KeyId: "alias/orders",
    };
    await expect(kinesis.deploy(changed)).rejects.toThrow("KMSDisabled");
    expect(live().RetentionPeriodHours).toBe(48);

    delete kinesis.before.startStreamEncryption;
    await kinesis.deploy(changed);
    expect(methods()).toEqual(["startStreamEncryption"]);
  });
});

describe("loss protection", () => {
  it("only shortens the retention if config asks for it", async () => {
    const week = { ...base, RetentionPeriodHours: 168 };
    await kinesis.deploy(week);
    live().RetentionPeriodHours = 8_760;
    await expect(kinesis.deploy(week)).resolves.toBe("noop");

    await expect(kinesis.deploy(base)).rejects.toThrow("set it to 24");
    expect(methods()).toEqual([]);

    await kinesis.deploy({ ...base, RetentionPeriodHours: 24 });
    expect(live().RetentionPeriodHours).toBe(24);
  });

  it("puts back a retention that someone shortened", async () => {
    const week = { ...base, RetentionPeriodHours: 168 };
    await kinesis.deploy(week);
    live().RetentionPeriodHours = 24;
    await expect(kinesis.deploy(week)).resolves.toBe("drift-update");
    expect(live().RetentionPeriodHours).toBe(168);
  });

  it("only stops the encryption of someone else if config asks for it", async () => {
    await kinesis.deploy(base);
    Object.assign(live(), { EncryptionType: "KMS", KeyId: "alias/theirs" });
    await expect(kinesis.deploy(base)).resolves.toBe("noop");
    const tagged = { ...base, Tags: { team: "shop" } };
    await kinesis.deploy(tagged);
    expect(methods()).toEqual(["tagResource"]);

    const plain = { ...tagged, EncryptionType: "NONE" as const };
    await expect(kinesis.deploy(plain)).resolves.toBe("drift-update");
    expect(methods()).toEqual(["stopStreamEncryption"]);
    expect(live().EncryptionType).toBe("NONE");
  });

  it("refuses to drop the encryption or the record size from config", async () => {
    const encrypted = {
      ...base,
      EncryptionType: "KMS" as const,
      KeyId: "alias/orders",
    };
    await kinesis.deploy({ ...encrypted, MaxRecordSizeInKiB: 2_048 });
    await expect(kinesis.deploy(base)).rejects.toThrow('set it to "NONE"');
    await expect(kinesis.deploy(encrypted)).rejects.toThrow("MaxRecordSize");
    expect(methods()).toEqual([]);
  });

  it("refuses to replace the stream", async () => {
    await kinesis.deploy(base);
    await expect(
      kinesis.deploy({ ...base, StreamName: "other" }),
    ).rejects.toThrow("Cannot replace an untested resource");
    expect([...streams.keys()]).toEqual([StreamName]);
  });
});

describe("ownership", () => {
  const theirs = {
    StreamARN: arnOf(StreamName),
    StreamStatus: "ACTIVE",
    Tags: {},
  };

  it("doesn't take over or delete a stream that has the name", async () => {
    streams.set(StreamName, theirs);
    await expect(kinesis.deploy(base)).rejects.toThrow("already exists");
    await kinesis.destroy();
    expect(methods()).toEqual([]);
  });

  it("doesn't take over a stream that appears during the create", async () => {
    kinesis.before.createStream = () => {
      streams.set(StreamName, structuredClone(theirs));
    };
    await expect(kinesis.deploy(base)).rejects.toThrow("already exists");
    await expect(kinesis.destroy()).rejects.toThrow("Cannot confirm");
    expect(streams.has(StreamName)).toBe(true);
  });

  it("keeps a stream whose create lost its reply until someone deletes it", async () => {
    kinesis.after.createStream = () => {
      throw lostReply("kinesis", "CreateStream");
    };
    await expect(kinesis.deploy(base)).rejects.toThrow();
    delete kinesis.after.createStream;

    await expect(kinesis.deploy(base)).rejects.toThrow("already exists");
    await expect(kinesis.destroy()).rejects.toThrow("Cannot confirm");
    expect(streams.has(StreamName)).toBe(true);
  });

  it("says that the stream exists if a setting fails after the create", async () => {
    kinesis.before.startStreamEncryption = () =>
      fail("StartStreamEncryption", "KMSNotFoundException", "not found");
    const encrypted = {
      ...base,
      EncryptionType: "KMS" as const,
      KeyId: "alias/missing",
    };
    await expect(kinesis.deploy(encrypted)).rejects.toThrow(
      "created the stream orders but couldn't finish its settings",
    );
    await expect(kinesis.destroy()).rejects.toThrow("Cannot confirm");
    expect(streams.has(StreamName)).toBe(true);
  });
});

describe("delete", () => {
  it("waits until the stream is gone", async () => {
    await kinesis.deploy(base);
    live().StreamStatus = "UPDATING";
    await kinesis.destroy();
    expect(kinesis.writes()).toEqual([["deleteStream", { StreamName }]]);
    expect(streams.size).toBe(0);
  });

  it("says what to remove if the stream is in use", async () => {
    await kinesis.deploy(base);
    kinesis.before.deleteStream = () =>
      fail("DeleteStream", "ResourceInUseException", "refused");
    await expect(kinesis.destroy()).rejects.toThrow("fan-out consumers");
    expect(streams.has(StreamName)).toBe(true);
  });
});

it.each([
  [{ ShardCount: 2 }, "only for a PROVISIONED stream"],
  [{ StreamModeDetails: { StreamMode: "PROVISIONED" } }, "needs ShardCount"],
  [
    { ...provisioned, RecordDistributionStrategy: "AUTO" },
    "only for an ON_DEMAND stream",
  ],
  [{ EncryptionType: "KMS" }, "needs KeyId"],
  [{ KeyId: "alias/orders" }, "needs EncryptionType"],
] as [Partial<KinesisStreamCreateParams>, string][])(
  "refuses %o before it calls Kinesis",
  async (params, message) => {
    await expect(kinesis.deploy({ ...base, ...params })).rejects.toThrow(
      message,
    );
    expect(methods()).toEqual([]);
  },
);
