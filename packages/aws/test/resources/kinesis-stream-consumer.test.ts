import { UNKNOWN_AFTER_APPLY } from "@notation/resource";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  KinesisResourcePolicy,
  KinesisStreamConsumer,
} from "src/resources/kinesis";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const StreamARN = "arn:aws:kinesis:us-west-2:123456789012:stream/clicks";

let consumers: Record<string, any>[];
let policies: Record<string, string>;
let emptyPolicy: string | undefined;
let failures: Record<string, Error[]>;
let made: number;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const lost = () =>
  Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });

const find = ({ ConsumerARN, ConsumerName }: any) => {
  const found = consumers.find((consumer) =>
    ConsumerARN
      ? consumer.ConsumerARN === ConsumerARN
      : consumer.ConsumerName === ConsumerName,
  );
  if (!found) throw awsError("ResourceNotFoundException");
  return found;
};

beforeEach(() => {
  consumers = [];
  policies = {};
  emptyPolicy = undefined;
  failures = {};
  made = 0;
  fake = fakeDeploys(
    sdkClient("kinesis", "KinesisClient"),
    [KinesisStreamConsumer, KinesisResourcePolicy],
    {
      DescribeStreamConsumer(input) {
        const consumer = find(input);
        const ConsumerDescription = { ...consumer };
        // The next read finds the change finished.
        if (consumer.ConsumerStatus === "CREATING") {
          consumer.ConsumerStatus = "ACTIVE";
        } else if (consumer.ConsumerStatus === "DELETING") {
          consumers = consumers.filter((other) => other !== consumer);
        }
        return { ConsumerDescription };
      },
      RegisterStreamConsumer({ Tags = {}, ...input }) {
        const Consumer = {
          ...input,
          Tags,
          ConsumerARN: `${StreamARN}/consumer/${input.ConsumerName}:${++made}`,
          ConsumerStatus: "CREATING",
        };
        consumers.push(Consumer);
        failing("RegisterStreamConsumer");
        return { Consumer };
      },
      DeregisterStreamConsumer(input) {
        failing("DeregisterStreamConsumer");
        find(input).ConsumerStatus = "DELETING";
      },
      ListTagsForResource: ({ ResourceARN }) => ({
        Tags: Object.entries(find({ ConsumerARN: ResourceARN }).Tags).map(
          ([Key, Value]) => ({ Key, Value }),
        ),
      }),
      TagResource({ ResourceARN, Tags }) {
        Object.assign(find({ ConsumerARN: ResourceARN }).Tags, Tags);
      },
      UntagResource({ ResourceARN, TagKeys }) {
        for (const key of TagKeys) {
          delete find({ ConsumerARN: ResourceARN }).Tags[key];
        }
      },
      GetResourcePolicy({ ResourceARN }) {
        const Policy = policies[ResourceARN] ?? emptyPolicy;
        if (Policy === undefined) throw awsError("ResourceNotFoundException");
        return { Policy };
      },
      PutResourcePolicy({ ResourceARN, Policy }) {
        failing("PutResourcePolicy");
        policies[ResourceARN] = Policy;
      },
      DeleteResourcePolicy({ ResourceARN }) {
        failing("DeleteResourcePolicy");
        if (!policies[ResourceARN]) throw awsError("ResourceNotFoundException");
        delete policies[ResourceARN];
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);
const deployConsumer = (config: { Tags?: Record<string, string> } = {}) =>
  fake.deploy(
    () =>
      new KinesisStreamConsumer("reader", {
        config: { StreamARN, ConsumerName: "reader", ...config },
      }),
  );

it("registers a consumer, changes its tags, and waits until it is gone", async () => {
  await deployConsumer({ Tags: { team: "shop" } });
  expect(consumers[0]!.ConsumerStatus).toBe("ACTIVE");
  await deployConsumer({ Tags: { team: "web" } });
  await deployConsumer({ Tags: { team: "web" } });
  expect(calls()).toEqual(["RegisterStreamConsumer", "TagResource"]);

  failures.DeregisterStreamConsumer = [awsError("LimitExceededException")];
  await fake.destroy();
  expect(calls()).toEqual([
    "DeregisterStreamConsumer",
    "DeregisterStreamConsumer",
  ]);
  expect(consumers).toEqual([]);
});

it("never takes over a consumer", async () => {
  failures.RegisterStreamConsumer = [lost()];
  await expect(deployConsumer()).rejects.toThrow();
  await expect(deployConsumer()).rejects.toThrow(
    "already has a consumer named reader",
  );
  expect(calls()).toEqual(["RegisterStreamConsumer"]);
  await fake.destroy().catch(() => {});
  expect(consumers).toHaveLength(1);
});

it("reports a name that is taken while it registers", async () => {
  failures.RegisterStreamConsumer = [
    awsError("ResourceInUseException", "Consumer exists"),
  ];
  await expect(deployConsumer()).rejects.toThrow("Consumer exists");
});

const statement = (account: string) => ({
  Effect: "Allow" as const,
  Principal: { AWS: account },
  Action: "kinesis:GetRecords",
  Resource: StreamARN,
});
const deployPolicy = (account = "111122223333") =>
  fake.deploy(
    () =>
      new KinesisResourcePolicy("share", {
        config: {
          ResourceARN: StreamARN,
          Policy: { Version: "2012-10-17", Statement: [statement(account)] },
        },
      }),
  );

it.each([undefined, "", "{}"])(
  "writes a policy where the answer is %j without one",
  async (answer) => {
    emptyPolicy = answer;
    // Kinesis is still changing the stream.
    failures.PutResourcePolicy = [awsError("ResourceInUseException")];
    await deployPolicy();
    expect(calls()).toEqual(["PutResourcePolicy", "PutResourcePolicy"]);

    // AWS can return the same policy in another form.
    policies[StreamARN] = JSON.stringify({
      Statement: {
        ...statement("arn:aws:iam::111122223333:root"),
        Action: ["kinesis:GetRecords"],
      },
      Version: "2012-10-17",
    });
    await deployPolicy();
    expect(calls()).toEqual([]);

    await deployPolicy("444455556666");
    expect(policies[StreamARN]).toContain("444455556666");
    await fake.destroy();
    expect(policies).toEqual({});
  },
);

it("sets back a policy that someone else changed", async () => {
  await deployPolicy();
  const ours = policies[StreamARN];
  policies[StreamARN] = JSON.stringify({
    Version: "2012-10-17",
    Statement: [statement("999999999999")],
  });
  await deployPolicy();
  expect(policies[StreamARN]).toBe(ours);
});

it("never overwrites or deletes the policy of someone else", async () => {
  const theirs = JSON.stringify({
    Version: "2012-10-17",
    Statement: [statement("999999999999")],
  });
  policies[StreamARN] = theirs;
  await expect(deployPolicy()).rejects.toThrow("already has a policy");
  await fake.destroy().catch(() => {});
  expect(calls()).toEqual([]);
  expect(policies[StreamARN]).toBe(theirs);
});

it("lets plan create the consumer again with a stream that was deleted", () => {
  const previous = { StreamARN, ConsumerName: "shop" };
  const reject = (desired: object) =>
    (KinesisStreamConsumer.rejectChange as any)(previous, desired, {
      replace: true,
    });
  expect(reject({ ...previous, StreamARN: UNKNOWN_AFTER_APPLY })).toBe(
    undefined,
  );
  expect(reject({ ...previous, ConsumerName: "other" })).toMatch("Replacing");
});
