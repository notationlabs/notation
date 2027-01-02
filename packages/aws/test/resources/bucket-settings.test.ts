import { createRequire } from "node:module";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  Bucket,
  BucketAccelerateConfiguration,
  BucketLogging,
  BucketNotificationConfiguration,
  BucketObjectLockConfiguration,
  BucketRequestPayment,
} from "src/resources/s3";
import { refusal, useFakeAws } from "../fake-aws";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

const require = createRequire(import.meta.url);
const { S3Client } = createRequire(
  require.resolve("@notation/blueprints-aws-s3/bucket"),
)("@aws-sdk/client-s3");

const queue = "arn:aws:sqs:us-west-2:123456789012:orders";
const topic = "arn:aws:sns:us-west-2:123456789012:orders";
const fn = "arn:aws:lambda:us-west-2:123456789012:function:orders";

/** The settings of the bucket `orders`. Undefined when it doesn't exist. */
let live:
  | {
      logging?: any;
      payer: string;
      accelerate?: string;
      versioning: boolean;
      lock?: { Rule?: any };
      notifications: any;
    }
  | undefined;
/** The errors that the next calls throw, by name. */
let failures: Record<string, Error[]>;
/** The errors that the next calls throw after they took effect, by name. */
let lost: Record<string, Error[]>;

const shift = (errors: Record<string, Error[]>, call: string) => {
  const error = errors[call]?.shift();
  if (error) throw error;
};
const bucket = (input: any) => {
  // Another account can take the name of a bucket that was deleted.
  expect(input.ExpectedBucketOwner).toBe("123456789012");
  if (!live || input.Bucket !== "orders") {
    throw refusal("NoSuchBucket", 404, "The specified bucket does not exist");
  }
  return live;
};
const put = (name: string, write: (input: any) => void) => (input: any) => {
  shift(failures, name);
  bucket(input);
  write(input);
  shift(lost, name);
};

const aws = useFakeAws({
  client: S3Client,
  classes: [
    Bucket,
    BucketAccelerateConfiguration,
    BucketLogging,
    BucketNotificationConfiguration,
    BucketObjectLockConfiguration,
    BucketRequestPayment,
  ],
  answers: {
    GetBucketLogging: (input) => ({ LoggingEnabled: bucket(input).logging }),
    PutBucketLogging: put("PutBucketLogging", (input) => {
      live!.logging = input.BucketLoggingStatus.LoggingEnabled;
    }),
    GetBucketRequestPayment: (input) => ({ Payer: bucket(input).payer }),
    PutBucketRequestPayment: put("PutBucketRequestPayment", (input) => {
      live!.payer = input.RequestPaymentConfiguration.Payer;
    }),
    GetBucketAccelerateConfiguration: (input) => ({
      Status: bucket(input).accelerate,
    }),
    PutBucketAccelerateConfiguration: put(
      "PutBucketAccelerateConfiguration",
      (input) => {
        live!.accelerate = input.AccelerateConfiguration.Status;
      },
    ),
    GetObjectLockConfiguration(input) {
      const { lock } = bucket(input);
      if (!lock) {
        throw refusal(
          "ObjectLockConfigurationNotFoundError",
          404,
          "Object Lock configuration does not exist for this bucket",
        );
      }
      return {
        ObjectLockConfiguration: { ObjectLockEnabled: "Enabled", ...lock },
      };
    },
    PutObjectLockConfiguration: put("PutObjectLockConfiguration", (input) => {
      if (!live!.versioning) {
        throw refusal(
          "InvalidBucketState",
          409,
          "Versioning must be 'Enabled' on the bucket to apply a Object Lock configuration",
        );
      }
      live!.lock = { Rule: input.ObjectLockConfiguration.Rule };
    }),
    GetBucketNotificationConfiguration: (input) => bucket(input).notifications,
    // S3 replaces everything, and returns lists in an order of its own.
    PutBucketNotificationConfiguration: put(
      "PutBucketNotificationConfiguration",
      (input) => {
        const config = structuredClone(input.NotificationConfiguration);
        for (const list of Object.values<any>(config)) {
          if (!Array.isArray(list)) continue;
          list.reverse();
          for (const entry of list) {
            entry.Events.reverse();
            for (const rule of entry.Filter?.Key.FilterRules ?? []) {
              rule.Name = rule.Name[0].toUpperCase() + rule.Name.slice(1);
            }
          }
        }
        live!.notifications = config;
      },
    ),
  },
});

const takeWrites = () => {
  const names = aws.writes();
  aws.calls = [];
  return names;
};

beforeEach(() => {
  live = { payer: "BucketOwner", versioning: true, notifications: {} };
  failures = {};
  lost = {};
});

const target = { TargetBucket: "logs", TargetPrefix: "orders/" };
const retention = {
  DefaultRetention: { Mode: "GOVERNANCE" as const, Days: 30 },
};
const toQueue = {
  QueueConfigurations: [
    { Id: "new", QueueArn: queue, Events: ["s3:ObjectCreated:*" as const] },
  ],
};

// What is the same for each setting. `off` is the state of a new bucket.
const settings = [
  {
    Resource: BucketLogging,
    call: "PutBucketLogging",
    config: { LoggingEnabled: target },
    changed: { LoggingEnabled: { ...target, TargetPrefix: "shop/" } },
    value: () => live!.logging,
    on: target,
    onChanged: { ...target, TargetPrefix: "shop/" },
    off: undefined,
    turnOn: () => void (live!.logging = target),
    turnOff: () => void (live!.logging = undefined),
  },
  {
    Resource: BucketRequestPayment,
    call: "PutBucketRequestPayment",
    config: { Payer: "Requester" },
    changed: { Payer: "BucketOwner" },
    value: () => live!.payer,
    on: "Requester",
    onChanged: "BucketOwner",
    off: "BucketOwner",
    turnOn: () => void (live!.payer = "Requester"),
    turnOff: () => void (live!.payer = "BucketOwner"),
  },
  {
    Resource: BucketAccelerateConfiguration,
    call: "PutBucketAccelerateConfiguration",
    config: { Status: "Enabled" },
    changed: { Status: "Suspended" },
    value: () => live!.accelerate ?? "Suspended",
    on: "Enabled",
    onChanged: "Suspended",
    off: "Suspended",
    turnOn: () => void (live!.accelerate = "Enabled"),
    turnOff: () => void (live!.accelerate = "Suspended"),
  },
  {
    Resource: BucketObjectLockConfiguration,
    call: "PutObjectLockConfiguration",
    config: { Rule: retention },
    changed: {
      Rule: { DefaultRetention: { Mode: "COMPLIANCE", Years: 1 } },
    },
    value: () => live!.lock?.Rule,
    on: retention,
    onChanged: { DefaultRetention: { Mode: "COMPLIANCE", Years: 1 } },
    off: undefined,
    turnOn: () => void (live!.lock = { Rule: retention }),
    turnOff: () => void (live!.lock = {}),
  },
  {
    Resource: BucketNotificationConfiguration,
    call: "PutBucketNotificationConfiguration",
    config: toQueue,
    changed: { EventBridgeConfiguration: {} },
    value: () => JSON.parse(JSON.stringify(live!.notifications)),
    on: toQueue,
    onChanged: { EventBridgeConfiguration: {} },
    off: {},
    turnOn: () => void (live!.notifications = toQueue),
    turnOff: () => void (live!.notifications = {}),
  },
];

describe.each(settings)("$call", (setting) => {
  const { call, config, changed, value } = setting;
  const Resource = setting.Resource as any;
  const deploy = (wanted: object = config, name = "orders") =>
    aws.deploy(() => {
      new Resource("setting", { config: { Bucket: name, ...wanted } });
    });

  it("turns the setting on, changes it, repairs drift and turns it off", async () => {
    await deploy();
    await deploy();
    expect(takeWrites()).toEqual([call]);
    expect(value()).toEqual(setting.on);

    await deploy(changed);
    await deploy(changed);
    expect(takeWrites()).toEqual([call]);
    expect(value()).toEqual(setting.onChanged);

    await deploy();
    setting.turnOff();
    await deploy();
    expect(value()).toEqual(setting.on);

    await aws.destroy();
    expect(value()).toEqual(setting.off);
  });

  it("refuses a setting that someone else made, and keeps it", async () => {
    setting.turnOn();
    await expect(deploy(changed)).rejects.toThrow("already has");
    await aws.destroy();
    expect(takeWrites()).toEqual([]);
    expect(value()).toEqual(setting.on);
  });

  it("finishes a create whose answer is lost or that S3 puts off", async () => {
    failures[call] = [refusal("OperationAborted", 409)];
    lost[call] = [refusal("InternalError", 500)];
    await deploy();
    expect(takeWrites()).toEqual([call, call, call]);
    expect(value()).toEqual(setting.on);
    await aws.destroy();
    expect(value()).toEqual(setting.off);
  });

  it("doesn't take the setting of an unfinished create", async () => {
    lost[call] = Array.from({ length: 20 }, () =>
      refusal("InternalError", 500),
    );
    await expect(deploy()).rejects.toThrow();
    lost = {};
    await expect(deploy()).rejects.toThrow("already has");
    await expect(aws.destroy()).rejects.toThrow("Check ownership");
    expect(value()).toEqual(setting.on);
  });

  it("gives up on a missing bucket, and succeeds without one on destroy", async () => {
    const there = live;
    live = undefined;
    await expect(deploy()).rejects.toThrow(
      "The specified bucket does not exist",
    );
    live = there;
    await deploy();
    live = undefined;
    await aws.destroy();
  });

  it("refuses another bucket", async () => {
    await deploy();
    takeWrites();
    await expect(deploy(config, "other")).rejects.toThrow(
      /Replacing this .* would|Cannot replace an untested resource/,
    );
    expect(takeWrites()).toEqual([]);
    expect(value()).toEqual(setting.on);
  });
});

describe("BucketObjectLockConfiguration", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new BucketObjectLockConfiguration("lock", {
        config: { Bucket: "orders", ...config },
      });
    });

  it("explains that the bucket needs versioning, and then works", async () => {
    live!.versioning = false;
    await expect(deploy({ Rule: retention })).rejects.toThrow(
      'Set the VersioningConfiguration of the bucket to { Status: "Enabled" }',
    );
    live!.versioning = true;
    await deploy({ Rule: retention });
    expect(live!.lock).toEqual({ Rule: retention });
  });

  it("works for a bucket that kept Object Lock after a destroy", async () => {
    await deploy({ Rule: retention });
    await aws.destroy();
    expect(live!.lock).toEqual({ Rule: undefined });
    await deploy({ Rule: retention });
    expect(live!.lock).toEqual({ Rule: retention });
  });

  it("leaves a rule alone that config never set", async () => {
    await deploy();
    expect(live!.lock).toEqual({ Rule: undefined });
    live!.lock = { Rule: retention };
    takeWrites();
    await deploy();
    await aws.destroy();
    expect(takeWrites()).toEqual([]);
    expect(live!.lock).toEqual({ Rule: retention });
  });

  it("removes the rule that config no longer sets", async () => {
    await deploy({ Rule: retention });
    await deploy();
    expect(live!.lock).toEqual({ Rule: undefined });
  });

  it("never turns Object Lock on while it deletes", async () => {
    await deploy({ Rule: retention });
    live!.lock = undefined;
    takeWrites();
    await aws.destroy();
    expect(takeWrites()).toEqual([]);
  });

  it.each([
    { Mode: "GOVERNANCE" },
    { Mode: "GOVERNANCE", Days: 1, Years: 1 },
    { Mode: "GOVERNANCE", Days: 0 },
    { Mode: "GOVERNANCE", DefaultEventHold: {} },
    { Days: 1 },
  ])("refuses the retention %o", async (DefaultRetention) => {
    await expect(deploy({ Rule: { DefaultRetention } })).rejects.toThrow();
    expect(aws.writes()).toEqual([]);
  });
});

describe("BucketLogging", () => {
  it("accepts a layout and grants that S3 returns in another form", async () => {
    const grants = [
      { Grantee: { Type: "CanonicalUser", ID: "1" }, Permission: "READ" },
      { Grantee: { Type: "CanonicalUser", ID: "2" }, Permission: "READ" },
    ] as const;
    const deploy = (TargetObjectKeyFormat: any) =>
      aws.deploy(() => {
        new BucketLogging("logging", {
          config: {
            Bucket: "orders",
            LoggingEnabled: {
              ...target,
              TargetGrants: [...grants],
              TargetObjectKeyFormat,
            },
          },
        });
      });
    const partitioned = {
      PartitionedPrefix: { PartitionDateSource: "EventTime" },
    };
    await deploy(partitioned);
    live!.logging.TargetGrants.reverse();
    live!.logging.TargetObjectKeyFormat = { PartitionedPrefix: {} };
    await deploy(partitioned);
    expect(takeWrites()).toEqual(["PutBucketLogging"]);

    live!.logging.TargetObjectKeyFormat = { SimplePrefix: {} };
    await deploy(partitioned);
    expect(live!.logging.TargetObjectKeyFormat).toEqual(partitioned);
  });
});

describe("BucketNotificationConfiguration", () => {
  const deploy = (config: any) =>
    aws.deploy(() => {
      new BucketNotificationConfiguration("events", {
        config: { Bucket: "orders", ...config },
      });
    });
  const rules = (...pairs: [string, string][]) => ({
    Key: { FilterRules: pairs.map(([Name, Value]) => ({ Name, Value })) },
  });
  const full = {
    QueueConfigurations: [
      {
        Id: "a",
        QueueArn: queue,
        Events: ["s3:ObjectCreated:*", "s3:ObjectRemoved:*"],
        Filter: rules(["prefix", "a/"], ["suffix", ".jpg"]),
      },
      {
        Id: "b",
        QueueArn: queue,
        Events: ["s3:ObjectCreated:*"],
        Filter: rules(["prefix", "b/"]),
      },
    ],
    TopicConfigurations: [
      { Id: "c", TopicArn: topic, Events: ["s3:ObjectTagging:*"] },
    ],
    LambdaFunctionConfigurations: [
      { Id: "d", LambdaFunctionArn: fn, Events: ["s3:ObjectRestore:*"] },
    ],
  };

  it("finds no change in what S3 returns in another order", async () => {
    await deploy(full);
    await deploy(full);
    expect(takeWrites()).toEqual(["PutBucketNotificationConfiguration"]);
  });

  it("sends the whole configuration, and removes what others add", async () => {
    await deploy(full);
    live!.notifications.EventBridgeConfiguration = {};
    live!.notifications.TopicConfigurations = undefined;
    await deploy(full);
    expect(live!.notifications).toMatchObject({
      TopicConfigurations: full.TopicConfigurations,
      EventBridgeConfiguration: undefined,
    });
    expect(live!.notifications.QueueConfigurations).toHaveLength(2);

    await deploy({ TopicConfigurations: full.TopicConfigurations });
    expect(JSON.parse(JSON.stringify(live!.notifications))).toEqual({
      TopicConfigurations: full.TopicConfigurations,
    });
  });

  it("waits for a new permission, and explains one that is missing", async () => {
    const refused = () =>
      refusal(
        "InvalidArgument",
        400,
        "Unable to validate the following destination configurations",
      );
    failures.PutBucketNotificationConfiguration = [refused(), refused()];
    await deploy(toQueue);
    expect(live!.notifications).toMatchObject(toQueue);

    failures.PutBucketNotificationConfiguration = Array.from(
      { length: 20 },
      refused,
    );
    await expect(deploy(full)).rejects.toThrow(
      "its policy lets s3.amazonaws.com use it",
    );
    expect(live!.notifications).toMatchObject(toQueue);
  });

  it.each([
    ["no destination", {}],
    ["an empty list", { QueueConfigurations: [] }],
    [
      "an entry without an ID",
      { QueueConfigurations: [{ QueueArn: queue, Events: ["s3:*"] }] },
    ],
    [
      "two prefixes",
      {
        TopicConfigurations: [
          {
            ...full.TopicConfigurations[0],
            Filter: rules(["prefix", "a"], ["Prefix", "b"]),
          },
        ],
      },
    ],
    [
      "a filter that never matches",
      {
        TopicConfigurations: [
          {
            ...full.TopicConfigurations[0],
            Filter: rules(["prefix", "my files/"]),
          },
        ],
      },
    ],
  ])("refuses %s", async (_name, config) => {
    await expect(deploy(config)).rejects.toThrow();
    expect(aws.writes()).toEqual([]);
  });
});

it("refuses to accelerate a bucket whose name has a period", async () => {
  await expect(
    aws.deploy(() => {
      new BucketAccelerateConfiguration("fast", {
        config: { Bucket: "my.orders", Status: "Enabled" },
      });
    }),
  ).rejects.toThrow("has a period");
});
