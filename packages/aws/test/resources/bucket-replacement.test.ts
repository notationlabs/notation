import { createRequire } from "node:module";
import { beforeEach, describe, expect, it } from "vitest";
import {
  BucketAnalyticsConfiguration,
  BucketIntelligentTieringConfiguration,
  BucketInventoryConfiguration,
  BucketReplicationConfiguration,
} from "src/resources/s3";
import { refusal, useFakeAws } from "../fake-aws";

const require = createRequire(import.meta.url);
const { S3Client } = createRequire(
  require.resolve("@notation/blueprints-aws-s3/bucket"),
)("@aws-sdk/client-s3");

/** The configurations of the buckets, by call, bucket and ID. */
let live: Map<string, any>;

const answers = (call: string, field: string, missing: string) => {
  const key = (input: any) => [call, input.Bucket, input.Id].join(" ");
  return {
    [`Get${call}`](input: any) {
      const found = live.get(key(input));
      if (!found) throw refusal(missing, 404, messages[missing]);
      return { [field]: found };
    },
    [`Put${call}`]: (input: any) => void live.set(key(input), input[field]),
    [`Delete${call}`]: (input: any) => void live.delete(key(input)),
  };
};
const messages: Record<string, string> = {
  NoSuchConfiguration: "The specified configuration does not exist.",
  ReplicationConfigurationNotFoundError:
    "The replication configuration was not found",
};

const aws = useFakeAws({
  client: S3Client,
  classes: [
    BucketAnalyticsConfiguration,
    BucketIntelligentTieringConfiguration,
    BucketInventoryConfiguration,
    BucketReplicationConfiguration,
  ],
  answers: {
    ...answers(
      "BucketReplication",
      "ReplicationConfiguration",
      "ReplicationConfigurationNotFoundError",
    ),
    ...answers(
      "BucketAnalyticsConfiguration",
      "AnalyticsConfiguration",
      "NoSuchConfiguration",
    ),
    ...answers(
      "BucketIntelligentTieringConfiguration",
      "IntelligentTieringConfiguration",
      "NoSuchConfiguration",
    ),
    ...answers(
      "BucketInventoryConfiguration",
      "InventoryConfiguration",
      "NoSuchConfiguration",
    ),
  },
});

beforeEach(() => {
  live = new Map();
});

const replication = {
  Resource: BucketReplicationConfiguration,
  config: {
    Role: "arn:aws:iam::123456789012:role/copies",
    Rules: [
      {
        ID: "all",
        Prefix: "",
        Status: "Enabled",
        Destination: { Bucket: "arn:aws:s3:::backup" },
      },
    ],
  },
};
const analytics = {
  Resource: BucketAnalyticsConfiguration,
  config: { Id: "one", StorageClassAnalysis: {} },
};
const tiering = {
  Resource: BucketIntelligentTieringConfiguration,
  config: {
    Id: "one",
    Status: "Enabled",
    Tierings: [{ AccessTier: "ARCHIVE_ACCESS", Days: 90 }],
  },
};
const inventory = {
  Resource: BucketInventoryConfiguration,
  config: {
    Id: "one",
    IsEnabled: true,
    IncludedObjectVersions: "All",
    Schedule: { Frequency: "Daily" },
    Destination: {
      S3BucketDestination: { Bucket: "arn:aws:s3:::reports", Format: "CSV" },
    },
  },
};

const deploy = ({ Resource, config }: any, change: object = {}) =>
  aws.deploy(() => {
    new Resource("setting", {
      config: { Bucket: "orders", ...config, ...change },
    });
  });

describe("the replacement of a configuration", () => {
  it.each([
    ["the bucket of a replication", replication, { Bucket: "other" }],
    ["the bucket of an analysis", analytics, { Bucket: "other" }],
    ["the ID of an analysis", analytics, { Id: "two" }],
  ])("is refused for %s", async (_name, setting, change) => {
    await deploy(setting);
    const before = new Map(live);
    aws.calls = [];
    await expect(deploy(setting, change)).rejects.toThrow(/Replacing this /);
    expect(aws.writes()).toEqual([]);
    expect(live).toEqual(before);
  });

  it.each([
    ["the bucket of an archive", tiering, { Bucket: "other" }],
    ["the ID of an archive", tiering, { Id: "two" }],
    ["the bucket of an inventory", inventory, { Bucket: "other" }],
    ["the ID of an inventory", inventory, { Id: "two" }],
  ])("is possible for %s", async (_name, setting, change) => {
    await deploy(setting);
    await deploy(setting, change);
    const wanted = { Bucket: "orders", Id: "one", ...change };
    expect([...live.keys()]).toEqual([
      expect.stringMatching(new RegExp(` ${wanted.Bucket} ${wanted.Id}$`)),
    ]);
  });
});
