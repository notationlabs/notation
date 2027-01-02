import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CloudWatchLogsDelivery,
  CloudWatchLogsDeliveryDestination,
  CloudWatchLogsDeliveryDestinationPolicy,
  CloudWatchLogsDeliverySource,
  CloudWatchLogsDestination,
} from "src/resources/cloudwatch-logs";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const arnOf = (kind: string) => `arn:aws:logs:us-west-2:123456789012:${kind}`;
const streamOf = (name: string) =>
  `arn:aws:kinesis:us-west-2:123456789012:stream/${name}`;
const RoleArn = "arn:aws:iam::123456789012:role/logs";

let deliveries: Record<string, any>[];
let destinations: Record<string, any>[];
/** The delivery sources and the delivery destinations, by ARN. */
let ends: Map<string, Record<string, any>>;
let tags: Record<string, Record<string, string>>;
let policy: string | undefined;
let made: number;
/** What AWS puts before the path of a new or changed delivery. */
let prefix: string;
/** Errors that a call throws after it took effect, one for each attempt. */
let lost: Record<string, Error[]>;
/** Errors that a call throws before it does anything. */
let refusals: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const notFound = () => awsError("ResourceNotFoundException");
const delivery = (id: string) => {
  const found = deliveries.find((entry) => entry.id === id);
  if (!found) throw notFound();
  return found;
};
const destination = (name: string) => {
  const found = destinations.find((entry) => entry.destinationName === name);
  if (!found) throw notFound();
  return found;
};
/** One entry on each page. */
const page = (entries: object[], nextToken = "0") => {
  const at = Number(nextToken);
  return {
    entries: entries.slice(at, at + 1),
    nextToken: at + 1 < entries.length ? String(at + 1) : undefined,
  };
};
/** Answers the calls for a delivery source or a delivery destination. */
const endAnswers = (kind: string, member: string, fixed: string[]) => {
  const arn = ({ name }: any) => arnOf(`${kind}:${name}`);
  const call = member[0]!.toUpperCase() + member.slice(1);
  const found = (input: any) => {
    const live = ends.get(arn(input));
    if (!live) throw notFound();
    return live;
  };
  return {
    // The answer has no tags, although AWS documents them.
    [`Get${call}`]: (input: any) => ({ [member]: found(input) }),
    [`Put${call}`]({ tags: added, ...input }: any) {
      const live = ends.get(arn(input));
      if (live && fixed.some((name) => live[name] !== input[name])) {
        throw awsError("ConflictException");
      }
      // A put removes what it leaves out, but keeps the tags.
      ends.set(arn(input), { ...input, arn: arn(input) });
      if (!live) tags[arn(input)] = added ?? {};
    },
    [`Delete${call}`](input: any) {
      found(input);
      ends.delete(arn(input));
    },
  };
};
const stored = (s3?: Record<string, any>) =>
  s3?.suffixPath ? { ...s3, suffixPath: prefix + s3.suffixPath } : s3;

const answers: Record<string, (input: any) => unknown> = {
  ...endAnswers("delivery-source", "deliverySource", [
    "resourceArn",
    "logType",
  ]),
  ...endAnswers("delivery-destination", "deliveryDestination", [
    "outputFormat",
  ]),
  DescribeDeliveries({ deliverySourceNames, nextToken }) {
    const { entries, ...rest } = page(
      deliveries.filter((entry) =>
        deliverySourceNames.includes(entry.deliverySourceName),
      ),
      nextToken,
    );
    return { deliveries: entries, ...rest };
  },
  CreateDelivery({ s3DeliveryConfiguration, tags: added, ...rest }) {
    const id = `delivery-${++made}`;
    const entry = {
      ...rest,
      id,
      arn: arnOf(`delivery:${id}`),
      deliveryDestinationType: "S3",
      s3DeliveryConfiguration: stored(s3DeliveryConfiguration),
    };
    tags[entry.arn] = added ?? {};
    deliveries.push(entry);
    return { delivery: entry };
  },
  GetDelivery({ id }) {
    return { delivery: delivery(id) };
  },
  UpdateDeliveryConfiguration({ id, s3DeliveryConfiguration, ...rest }) {
    // The worst case: what the request leaves out is removed.
    Object.assign(
      delivery(id),
      { recordFields: undefined, fieldDelimiter: undefined },
      rest,
      { s3DeliveryConfiguration: stored(s3DeliveryConfiguration) },
    );
  },
  DeleteDelivery({ id }) {
    deliveries.splice(deliveries.indexOf(delivery(id)), 1);
  },

  DescribeDestinations({ DestinationNamePrefix, nextToken }) {
    const { entries, ...rest } = page(
      destinations.filter((entry) =>
        entry.destinationName.startsWith(DestinationNamePrefix),
      ),
      nextToken,
    );
    return { destinations: entries, ...rest };
  },
  PutDestination({ destinationName, tags: added, ...rest }) {
    const arn = arnOf(`destination:${destinationName}`);
    const entry = { destinationName, ...rest, arn };
    // The worst case: it removes the policy.
    destinations = destinations.filter((other) => other.arn !== arn);
    destinations.push(entry);
    tags[arn] = added ?? {};
    return { destination: entry };
  },
  PutDestinationPolicy({ destinationName, accessPolicy }) {
    destination(destinationName).accessPolicy = accessPolicy;
  },
  DeleteDestination({ destinationName }) {
    destinations.splice(destinations.indexOf(destination(destinationName)), 1);
  },

  GetDeliveryDestinationPolicy() {
    if (!policy) throw notFound();
    return { policy: { deliveryDestinationPolicy: policy } };
  },
  PutDeliveryDestinationPolicy({ deliveryDestinationPolicy }) {
    policy = deliveryDestinationPolicy;
  },
  DeleteDeliveryDestinationPolicy() {
    if (!policy) throw notFound();
    policy = undefined;
  },

  ListTagsForResource: ({ resourceArn }) => ({ tags: tags[resourceArn] }),
  TagResource({ resourceArn, tags: added }) {
    Object.assign((tags[resourceArn] ??= {}), added);
  },
  UntagResource({ resourceArn, tagKeys }) {
    for (const key of tagKeys) delete tags[resourceArn]![key];
  },
};

beforeEach(() => {
  deliveries = [];
  destinations = [];
  ends = new Map();
  tags = {};
  policy = undefined;
  made = 0;
  prefix = "";
  lost = {};
  refusals = {};
  fake = fakeDeploys(
    sdkClient("cloudwatch-logs", "CloudWatchLogsClient"),
    [
      CloudWatchLogsDelivery,
      CloudWatchLogsDeliveryDestination,
      CloudWatchLogsDeliveryDestinationPolicy,
      CloudWatchLogsDeliverySource,
      CloudWatchLogsDestination,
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
const unavailable = () =>
  awsError("ServiceUnavailableException", "unavailable", 500);
const allow = (AWS: string, Resource: string) => ({
  Version: "2012-10-17" as const,
  Statement: [
    {
      Effect: "Allow" as const,
      Principal: { AWS },
      Action: "logs:PutSubscriptionFilter",
      Resource,
    },
  ],
});

describe("CloudWatchLogsDelivery", () => {
  const to = arnOf("delivery-destination:archive");
  type Config = Partial<
    ConstructorParameters<typeof CloudWatchLogsDelivery>[1]["config"]
  >;
  const deploy = (config: Config = {}) =>
    fake.deploy(() => {
      new CloudWatchLogsDelivery("delivery", {
        config: {
          DeliverySourceName: "cdn",
          DeliveryDestinationArn: to,
          ...config,
        },
      });
    });
  const suffixPath = "{yyyy}/{MM}";

  it("accepts the prefix of AWS, and repairs another path", async () => {
    prefix = "AWSLogs/123456789012/CloudFront/";
    const config = { S3DeliveryConfiguration: { suffixPath } };
    await deploy(config);
    await deploy(config);
    expect(writes()).toEqual(["CreateDelivery"]);
    deliveries[0]!.s3DeliveryConfiguration.suffixPath = "other";
    await deploy(config);
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateDeliveryConfiguration",
        expect.objectContaining({ s3DeliveryConfiguration: { suffixPath } }),
      ],
    ]);
    await fake.destroy();
    expect(deliveries).toEqual([]);
  });

  it("sends back what someone else set, and nothing for S3", async () => {
    await deploy({ RecordFields: ["date"] });
    fake.takeWrites();
    deliveries[0]!.fieldDelimiter = "|";
    deliveries[0]!.s3DeliveryConfiguration = { suffixPath: "default" };
    await deploy({ RecordFields: ["date", "time"] });
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateDeliveryConfiguration",
        {
          id: "delivery-1",
          recordFields: ["date", "time"],
          fieldDelimiter: "|",
          s3DeliveryConfiguration: undefined,
        },
      ],
    ]);
  });

  it("takes another order of the fields for a change", async () => {
    await deploy({ RecordFields: ["date", "time"] });
    deliveries[0]!.recordFields = ["time", "date"];
    await deploy({ RecordFields: ["date", "time"] });
    expect(deliveries[0]!.recordFields).toEqual(["date", "time"]);
  });

  it("changes only the tags if nothing else changed", async () => {
    await deploy({ Tags: { team: "shop", old: "1" } });
    fake.takeWrites();
    await deploy({ Tags: { team: "web" } });
    expect(writes()).toEqual(["UntagResource", "TagResource"]);
    expect(tags[deliveries[0]!.arn]).toEqual({ team: "web" });
  });

  it("refuses to remove a setting, also inside the S3 settings", async () => {
    await deploy({
      FieldDelimiter: ",",
      S3DeliveryConfiguration: { suffixPath, enableHiveCompatiblePath: true },
    });
    fake.takeWrites();
    await expect(
      deploy({
        FieldDelimiter: ",",
        S3DeliveryConfiguration: { enableHiveCompatiblePath: true },
      }),
    ).rejects.toThrow("how to remove S3DeliveryConfiguration.suffixPath");
    expect(writes()).toEqual([]);
  });

  it("refuses another destination, and keeps the delivery", async () => {
    await deploy();
    fake.takeWrites();
    await expect(deploy({ DeliveryDestinationArn: `${to}-2` })).rejects.toThrow(
      "can't change DeliveryDestinationArn",
    );
    expect(writes()).toEqual([]);
  });

  // `--replace` keeps the params, so only this check sees it.
  it.each([CloudWatchLogsDelivery, CloudWatchLogsDestination])(
    "refuses a replacement that someone asks for",
    (Class) => {
      const check = Class.rejectChange as any;
      const context = { replace: true, requested: true };
      expect(check({}, {}, context)).toContain("Replacing this");
      expect(check({}, undefined, { replace: false })).toBeUndefined();
    },
  );

  it("never takes over a delivery", async () => {
    const theirs = (id: string, arn: string) => ({
      id,
      arn: arnOf(`delivery:${id}`),
      deliverySourceName: "cdn",
      deliveryDestinationArn: arn,
    });
    // The second page has the same pair.
    deliveries = [theirs("a", `${to}-2`), theirs("b", to)];
    await expect(deploy()).rejects.toThrow("is already connected");
    deliveries.pop();
    refusals.CreateDelivery = [awsError("ConflictException")];
    await expect(deploy()).rejects.toThrow("is already connected");
    await fake.destroy();
    expect(deliveries).toHaveLength(1);
  });

  it("refuses the delivery of an interrupted create", async () => {
    lost.CreateDelivery = [unavailable(), unavailable(), unavailable()];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow();
    expect(deliveries).toHaveLength(1);
  });
});

describe("CloudWatchLogsDeliverySource", () => {
  type Config = Partial<
    ConstructorParameters<typeof CloudWatchLogsDeliverySource>[1]["config"]
  >;
  const deploy = (config: Config = {}) =>
    fake.deploy(() => {
      new CloudWatchLogsDeliverySource("source", {
        config: {
          DeliverySourceName: "cdn",
          ResourceArn: "arn:aws:cloudfront::123456789012:distribution/ONE",
          LogType: "ACCESS_LOGS",
          Tags: { team: "shop" },
          ...config,
        },
      });
    });

  it("reads the tags, and changes only those that differ", async () => {
    await deploy();
    await deploy();
    expect(writes()).toEqual(["PutDeliverySource"]);
    tags[arnOf("delivery-source:cdn")] = { team: "theirs", added: "1" };
    await deploy();
    expect(writes()).toEqual(["UntagResource", "TagResource"]);
    expect(tags[arnOf("delivery-source:cdn")]).toEqual({ team: "shop" });
    await fake.destroy();
    expect(ends.size).toBe(0);
  });

  it.each([
    { DeliverySourceName: "other" },
    { ResourceArn: "arn:aws:cloudfront::123456789012:distribution/TWO" },
    { LogType: "OTHER_LOGS" },
  ])("refuses to change %o, and keeps the source", async (change) => {
    await deploy();
    fake.takeWrites();
    await expect(deploy(change)).rejects.toThrow("would stop its deliveries");
    expect(writes()).toEqual([]);
  });

  it("refuses a source that someone made again with another type", async () => {
    await deploy();
    fake.takeWrites();
    ends.get(arnOf("delivery-source:cdn"))!.logType = "OTHER_LOGS";
    await expect(deploy()).rejects.toThrow("would stop its deliveries");
    expect(writes()).toEqual([]);
  });

  it("never changes or deletes the source of someone else", async () => {
    const arn = arnOf("delivery-source:cdn");
    ends.set(arn, { name: "cdn", arn });
    await expect(deploy()).rejects.toThrow("already exists");
    await fake.destroy();
    expect(writes()).toEqual([]);
  });
});

describe("CloudWatchLogsDeliveryDestination", () => {
  const bucket = (name: string) => ({
    destinationResourceArn: `arn:aws:s3:::${name}`,
  });
  type Config = Partial<
    ConstructorParameters<typeof CloudWatchLogsDeliveryDestination>[1]["config"]
  >;
  const deploy = (config: Config = {}) =>
    fake.deploy(() => {
      new CloudWatchLogsDeliveryDestination("destination", {
        config: {
          DeliveryDestinationName: "archive",
          OutputFormat: "json",
          DeliveryDestinationConfiguration: bucket("one"),
          Tags: { team: "shop" },
          ...config,
        },
      });
    });

  it("changes the bucket, and keeps the format and a role", async () => {
    await deploy();
    await deploy();
    expect(writes()).toEqual(["PutDeliveryDestination"]);
    const live = () => ends.get(arnOf("delivery-destination:archive"))!;
    live().roleArn = RoleArn;
    await deploy({ DeliveryDestinationConfiguration: bucket("two") });
    expect(writes()).toEqual(["PutDeliveryDestination"]);
    expect(live()).toMatchObject({
      outputFormat: "json",
      deliveryDestinationConfiguration: bucket("two"),
      roleArn: RoleArn,
    });
    await fake.destroy();
    expect(ends.size).toBe(0);
  });

  it.each([
    { DeliveryDestinationName: "other" },
    { OutputFormat: "plain" as const },
    { OutputFormat: undefined },
    { DeliveryDestinationType: "S3" as const },
  ])("refuses to change %o, and keeps the destination", async (change) => {
    await deploy();
    fake.takeWrites();
    await expect(deploy(change)).rejects.toThrow("would stop its deliveries");
    expect(writes()).toEqual([]);
  });

  it("sends the bucket of config, and not that of someone else", async () => {
    await deploy({ RoleArn });
    const live = () => ends.get(arnOf("delivery-destination:archive"))!;
    live().deliveryDestinationConfiguration = bucket("theirs");
    await deploy({ RoleArn: `${RoleArn}-2` });
    expect(live()).toMatchObject({
      deliveryDestinationConfiguration: bucket("one"),
      roleArn: `${RoleArn}-2`,
    });
    await deploy();
    expect(live().roleArn).toBeUndefined();
  });

  it("refuses a destination that someone made again as another", async () => {
    await deploy();
    fake.takeWrites();
    ends.get(arnOf("delivery-destination:archive"))!.outputFormat = "plain";
    await expect(deploy()).rejects.toThrow("would stop its deliveries");
    expect(writes()).toEqual([]);
  });

  it("never changes or deletes the destination of someone else", async () => {
    const arn = arnOf("delivery-destination:archive");
    ends.set(arn, { name: "archive", arn });
    await expect(deploy()).rejects.toThrow("already exists");
    await fake.destroy();
    expect(writes()).toEqual([]);
  });
});

describe("CloudWatchLogsDestination", () => {
  const ours = allow("999999999999", arnOf("destination:central"));
  type Config = Partial<
    ConstructorParameters<typeof CloudWatchLogsDestination>[1]["config"]
  >;
  const deploy = (config: Config = {}) =>
    fake.deploy(() => {
      new CloudWatchLogsDestination("central", {
        config: {
          DestinationName: "central",
          TargetArn: streamOf("logs"),
          RoleArn,
          AccessPolicy: ours,
          Tags: { team: "shop" },
          ...config,
        },
      });
    });

  it("writes the policy and the tags again after another change", async () => {
    // A name that starts with the same text is another destination.
    destinations = [
      { destinationName: "central-2", arn: arnOf("destination:central-2") },
    ];
    await deploy();
    expect(writes()).toEqual(["PutDestination", "PutDestinationPolicy"]);
    await deploy();
    expect(writes()).toEqual([]);
    await deploy({ TargetArn: streamOf("new") });
    expect(writes()).toEqual([
      "PutDestination",
      "PutDestinationPolicy",
      "TagResource",
    ]);
    const live = destination("central");
    expect(live.targetArn).toBe(streamOf("new"));
    expect(JSON.parse(live.accessPolicy)).toEqual(ours);
    await fake.destroy();
    expect(destinations.map((entry) => entry.destinationName)).toEqual([
      "central-2",
    ]);
  });

  it("changes only the policy, and forces it only if config says so", async () => {
    await deploy();
    fake.takeWrites();
    const next = allow("888888888888", arnOf("destination:central"));
    await deploy({ AccessPolicy: next, ForceUpdate: true });
    const changes = fake.takeWrites();
    expect(changes).toEqual([
      ["PutDestinationPolicy", expect.objectContaining({ forceUpdate: true })],
    ]);
    expect(JSON.parse(changes[0]![1].accessPolicy)).toEqual(next);
  });

  it("finishes a destination whose policy AWS refused", async () => {
    refusals.PutDestinationPolicy = [awsError("InvalidParameterException")];
    await expect(deploy()).rejects.toThrow("couldn't configure it");
    await deploy();
    expect(writes()).toEqual([
      "PutDestination",
      "PutDestinationPolicy",
      "PutDestinationPolicy",
    ]);
    await fake.destroy();
    expect(destinations).toEqual([]);
  });

  it("makes the destination once if the policy has to wait", async () => {
    refusals.PutDestinationPolicy = [awsError("OperationAbortedException")];
    await deploy();
    expect(writes()).toEqual([
      "PutDestination",
      "PutDestinationPolicy",
      "PutDestinationPolicy",
    ]);
  });

  it("waits for a new role, also when the role changes", async () => {
    const refused = () =>
      awsError(
        "InvalidParameterException",
        "Could not deliver test message to specified destination. Check if the destination is valid.",
      );
    refusals.PutDestination = [refused(), refused()];
    await deploy();
    expect(writes().slice(-2)).toEqual([
      "PutDestination",
      "PutDestinationPolicy",
    ]);
    refusals.PutDestination = [refused()];
    await deploy({ RoleArn: `${RoleArn}-2` });
    expect(destination("central").roleArn).toBe(`${RoleArn}-2`);
  });

  it("refuses another name, and keeps the destination", async () => {
    await deploy();
    fake.takeWrites();
    await expect(deploy({ DestinationName: "other" })).rejects.toThrow(
      "DestinationName can't change",
    );
    expect(writes()).toEqual([]);
  });

  it("never overwrites or deletes the destination of someone else", async () => {
    destinations = [
      {
        destinationName: "central",
        arn: arnOf("destination:central"),
        targetArn: streamOf("theirs"),
      },
    ];
    await expect(deploy()).rejects.toThrow("already exists");
    await fake.destroy();
    expect(writes()).toEqual([]);
  });

  it("doesn't take over the destination of an interrupted create", async () => {
    lost.PutDestination = [unavailable(), unavailable(), unavailable()];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow();
    expect(destinations).toHaveLength(1);
    expect(writes()).not.toContain("PutDestinationPolicy");
  });
});

describe("CloudWatchLogsDeliveryDestinationPolicy", () => {
  const ours = allow("999999999999", arnOf("delivery-destination:archive"));
  const deploy = () =>
    fake.deploy(() => {
      new CloudWatchLogsDeliveryDestinationPolicy("policy", {
        config: {
          DeliveryDestinationName: "archive",
          DeliveryDestinationPolicy: ours,
        },
      });
    });

  it("repairs drift, but ignores another form of the same policy", async () => {
    await deploy();
    policy = JSON.stringify(
      allow(
        "arn:aws:iam::999999999999:root",
        arnOf("delivery-destination:archive"),
      ),
      null,
      2,
    );
    await deploy();
    expect(writes()).toEqual(["PutDeliveryDestinationPolicy"]);
    policy = JSON.stringify(allow("*", "*"));
    await deploy();
    expect(JSON.parse(policy!)).toEqual(ours);
    await fake.destroy();
    expect(policy).toBeUndefined();
  });

  it("refuses a policy that exists, and keeps it", async () => {
    policy = JSON.stringify(allow("888888888888", "*"));
    await expect(deploy()).rejects.toThrow("already has a policy");
    await fake.destroy();
    expect(writes()).toEqual([]);
  });

  it("counts as gone when the destination is gone", async () => {
    await deploy();
    policy = undefined;
    await fake.destroy();
  });
});
