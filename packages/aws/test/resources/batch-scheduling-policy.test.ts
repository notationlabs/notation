import { afterEach, beforeEach, expect, it } from "vitest";
import { BatchSchedulingPolicy } from "src/resources/batch";
import { fakeDeploys, refusal } from "./fake-deploy";

type Live = Record<string, any>;
type Config = NonNullable<
  ConstructorParameters<typeof BatchSchedulingPolicy>[1]
>["config"];

const arnOf = (name: string) =>
  `arn:aws:batch:us-east-1:123456789012:scheduling-policy/${name}`;

let policies: Live[];
let fake: ReturnType<typeof fakeDeploys>;
/** Whether the reply of the next create gets lost. */
let losesReply: boolean;

const find = (arn: string) => policies.find((policy) => policy.arn === arn);

beforeEach(() => {
  policies = [];
  losesReply = false;
  fake = fakeDeploys(
    "batch",
    "BatchClient",
    {
      // One policy on each page.
      ListSchedulingPolicies({ nextToken = "0" }) {
        const index = Number(nextToken);
        const { arn } = policies[index] ?? {};
        return {
          schedulingPolicies: arn ? [{ arn }] : [],
          nextToken: index + 1 < policies.length ? `${index + 1}` : undefined,
        };
      },
      DescribeSchedulingPolicies: ({ arns }) => ({
        schedulingPolicies: arns.flatMap((arn: string) => find(arn) ?? []),
      }),
      CreateSchedulingPolicy({ name, tags = {}, ...settings }) {
        policies.push({ arn: arnOf(name), name, tags, ...settings });
        if (losesReply) throw refusal("ServerException", 400, "Lost");
        return { arn: arnOf(name), name };
      },
      UpdateSchedulingPolicy({ arn, ...settings }) {
        Object.assign(find(arn)!, settings);
      },
      DeleteSchedulingPolicy({ arn }) {
        policies = policies.filter((policy) => policy.arn !== arn);
      },
      TagResource({ resourceArn, tags }) {
        Object.assign(find(resourceArn)!.tags, tags);
      },
      UntagResource({ resourceArn, tagKeys }) {
        for (const key of tagKeys) delete find(resourceArn)!.tags[key];
      },
    },
    [BatchSchedulingPolicy],
  );
});

afterEach(() => fake.close());

const fair = {
  Name: "shares",
  FairsharePolicy: {
    shareDecaySeconds: 3600,
    shareDistribution: [
      { shareIdentifier: "web", weightFactor: 0.5 },
      { shareIdentifier: "reports" },
    ],
  },
};
const declare =
  (config: object = fair) =>
  () =>
    void new BatchSchedulingPolicy("policy", { config: config as Config });

it("creates a policy, and then changes nothing", async () => {
  await fake.deploy(declare({ ...fair, Tags: { team: "shop" } }));
  expect(fake.writes).toEqual([
    [
      "CreateSchedulingPolicy",
      {
        name: "shares",
        fairsharePolicy: fair.FairsharePolicy,
        tags: { team: "shop" },
      },
    ],
  ]);
  // Batch can return the shares in another order.
  policies[0]!.fairsharePolicy.shareDistribution.reverse();
  await fake.deployWithDrift(declare({ ...fair, Tags: { team: "shop" } }));
  expect(fake.calls()).toEqual(["CreateSchedulingPolicy"]);
});

it("refuses a name on any page that is taken", async () => {
  policies = ["first", "second", "shares"].map((name) => ({
    arn: arnOf(name),
    name,
  }));
  await expect(fake.deploy(declare())).rejects.toThrow("already exists");
  expect(fake.writes).toEqual([]);
});

it("doesn't make a second policy after a create whose reply is lost", async () => {
  losesReply = true;
  await expect(fake.deploy(declare())).rejects.toThrow();
  losesReply = false;
  await expect(fake.deploy(declare())).rejects.toThrow("already exists");
  expect(policies).toHaveLength(1);
});

it("keeps what someone else added when it changes a policy", async () => {
  await fake.deploy(declare());
  policies[0]!.fairsharePolicy.computeReservation = 10;
  const changed = { ...fair.FairsharePolicy, shareDecaySeconds: 7200 };
  await fake.deploy(
    declare({ ...fair, FairsharePolicy: changed, Tags: { team: "shop" } }),
  );
  expect(fake.writes.slice(1)).toEqual([
    [
      "UpdateSchedulingPolicy",
      {
        arn: arnOf("shares"),
        fairsharePolicy: { ...changed, computeReservation: 10 },
      },
    ],
    ["TagResource", { resourceArn: arnOf("shares"), tags: { team: "shop" } }],
  ]);
});

it("corrects what someone else changed", async () => {
  await fake.deploy(declare());
  policies[0]!.fairsharePolicy.shareDecaySeconds = 600;
  await fake.deployWithDrift(declare());
  expect(policies[0]!.fairsharePolicy).toEqual(fair.FairsharePolicy);
});

it.each([
  [
    "the other kind",
    { Name: "shares", QuotaSharePolicy: quota() },
    "other kind",
  ],
  [
    "a removed member",
    { ...fair, FairsharePolicy: { shareDecaySeconds: 3600 } },
    "FairsharePolicy.shareDistribution",
  ],
  ["another name", { ...fair, Name: "other" }, "can't rename"],
])("refuses %s", async (_name, config, message) => {
  await fake.deploy(declare());
  await expect(fake.deploy(declare(config))).rejects.toThrow(message);
  expect(fake.calls()).toEqual(["CreateSchedulingPolicy"]);
});

it.each([
  ["no policy", { Name: "shares" }, "Set either"],
  ["both", { ...fair, QuotaSharePolicy: quota() }, "Set either"],
  [
    "a period that Batch would raise",
    { Name: "shares", FairsharePolicy: { shareDecaySeconds: 60 } },
    "shareDecaySeconds",
  ],
])("refuses a config with %s", async (_name, config, message) => {
  await expect(fake.deploy(declare(config))).rejects.toThrow(message);
  expect(fake.writes).toEqual([]);
});

it("deletes a policy once, and accepts one that is gone", async () => {
  await fake.deploy(declare());
  await fake.destroy();
  expect(policies).toEqual([]);
  await fake.deploy(declare());
  policies = [];
  fake.writes.length = 0;
  await fake.destroy();
  expect(fake.writes).toEqual([]);
});

function quota() {
  return { idleResourceAssignmentStrategy: "FIFO" };
}
