import { beforeEach, describe, expect, it } from "vitest";
import { Subscription } from "src/resources/sns";
import { snsClient } from "src/resources/utils/aws-clients";
import { awsError, fakeDeploys, lostReply } from "./fake-deploys";

const TopicArn = "arn:aws:sns:us-west-2:123456789012:orders";
const queue = "arn:aws:sqs:us-west-2:123456789012:orders";
const otherQueue = "arn:aws:sqs:us-west-2:123456789012:other";
const RedrivePolicy = {
  deadLetterTargetArn: "arn:aws:sqs:us-west-2:123456789012:failed",
};

type Attributes = Record<string, string | undefined>;
type Fake = { Protocol: string; Endpoint: string; attributes: Attributes };

let subscriptions: Map<string, Fake>;
let created: number;

const sns = fakeDeploys(Subscription, snsClient, {
  // One subscription a page.
  listSubscriptionsByTopic({ NextToken = "0" }) {
    const all = [...subscriptions].map(([SubscriptionArn, entry]) => ({
      SubscriptionArn: entry.attributes.PendingConfirmation
        ? "PendingConfirmation"
        : SubscriptionArn,
      Protocol: entry.Protocol,
      Endpoint: entry.Endpoint,
      TopicArn,
    }));
    const next = Number(NextToken) + 1;
    return {
      Subscriptions: all.slice(next - 1, next),
      NextToken: next < all.length ? String(next) : undefined,
    };
  },
  subscribe({ Protocol, Endpoint, Attributes }) {
    const SubscriptionArn = `${TopicArn}:${++created}`;
    subscriptions.set(SubscriptionArn, {
      Protocol,
      Endpoint,
      attributes: {
        ...Attributes,
        ...(Protocol === "email" && { PendingConfirmation: "true" }),
      },
    });
    return { SubscriptionArn };
  },
  getSubscriptionAttributes({ SubscriptionArn }) {
    const entry = subscriptions.get(SubscriptionArn);
    if (!entry) {
      throw awsError(
        "sns",
        "GetSubscriptionAttributes",
        "NotFoundException",
        "not found",
      );
    }
    const { FilterPolicyScope, ...attributes }: Attributes = entry.attributes;
    return {
      Attributes: {
        PendingConfirmation: "false",
        RawMessageDelivery: "false",
        ...attributes,
        // SNS hides the scope without a policy.
        ...(attributes.FilterPolicy && { FilterPolicyScope }),
      },
    };
  },
  setSubscriptionAttributes(input) {
    const { attributes } = subscriptions.get(input.SubscriptionArn)!;
    const { AttributeName, AttributeValue } = input;
    const next: Attributes = {
      ...attributes,
      [AttributeName]: AttributeValue,
    };
    if (next.FilterPolicy === "{}") delete next.FilterPolicy;
    const nested = Object.values(JSON.parse(next.FilterPolicy ?? "{}")).some(
      (rule) => !Array.isArray(rule),
    );
    if (nested && next.FilterPolicyScope !== "MessageBody") {
      throw awsError(
        "sns",
        "SetSubscriptionAttributes",
        "InvalidParameterException",
        "invalid input",
      );
    }
    subscriptions.get(input.SubscriptionArn)!.attributes = next;
  },
  unsubscribe({ SubscriptionArn }) {
    if (subscriptions.get(SubscriptionArn)?.attributes.PendingConfirmation) {
      throw awsError(
        "sns",
        "Unsubscribe",
        "InvalidParameterException",
        "refused",
      );
    }
    subscriptions.delete(SubscriptionArn);
  },
});

beforeEach(() => {
  subscriptions = new Map([
    ["theirs", { Protocol: "sqs", Endpoint: otherQueue, attributes: {} }],
  ]);
  created = 0;
});

const base = { TopicArn, Protocol: "sqs" as const, Endpoint: queue };
const ours = () => subscriptions.get(`${TopicArn}:1`);
const sets = () =>
  sns.writes().map(([, input]) => [input.AttributeName, input.AttributeValue]);

describe("settings", () => {
  it("sets every setting on create, and puts back the defaults of what config removes", async () => {
    const config = {
      ...base,
      RawMessageDelivery: true,
      FilterPolicyScope: "MessageBody" as const,
      FilterPolicy: { order: { total: [{ numeric: [">", 1e-7] }] } },
      RedrivePolicy,
    };
    await sns.deploy(config);
    expect(sns.writes()).toEqual([
      [
        "subscribe",
        {
          ...base,
          ReturnSubscriptionArn: true,
          Attributes: {
            RawMessageDelivery: "true",
            FilterPolicyScope: "MessageBody",
            FilterPolicy: JSON.stringify(config.FilterPolicy),
            RedrivePolicy: JSON.stringify(RedrivePolicy),
          },
        },
      ],
    ]);
    await expect(sns.deploy(config)).resolves.toBe("noop");

    await expect(sns.deploy(base)).resolves.toBe("update");
    expect(sets()).toEqual([
      ["RedrivePolicy", undefined],
      ["RawMessageDelivery", "false"],
      ["FilterPolicy", "{}"],
    ]);
    await expect(sns.deploy(base)).resolves.toBe("noop");
  });

  it("changes the scope and the policy in the order that SNS accepts", async () => {
    const flat = { ...base, FilterPolicy: { kind: ["created"] } };
    const nested = {
      ...base,
      FilterPolicyScope: "MessageBody" as const,
      FilterPolicy: { order: { kind: ["created"] } },
    };
    await sns.deploy(flat);
    await sns.deploy(nested);
    expect(sets().map(([name]) => name)).toEqual([
      "FilterPolicyScope",
      "FilterPolicy",
    ]);
    await sns.deploy(flat);
    expect(sets().map(([name]) => name)).toEqual([
      "FilterPolicy",
      "FilterPolicyScope",
    ]);
    await expect(sns.deploy(flat)).resolves.toBe("noop");
  });

  it("puts back what someone changed, with the scope that SNS hid", async () => {
    const config = { ...base, FilterPolicy: { kind: ["created"] } };
    await sns.deploy(config);
    ours()!.attributes = { FilterPolicyScope: "MessageBody" };

    await expect(sns.deploy(config)).resolves.toBe("drift-update");
    expect(ours()!.attributes).toMatchObject({
      FilterPolicy: '{"kind":["created"]}',
      FilterPolicyScope: "MessageAttributes",
    });
  });
});

describe("ownership", () => {
  it("doesn't take over or delete a subscription of the endpoint", async () => {
    const email = { ...base, Protocol: "email" as const, Endpoint: "a@b.test" };
    subscriptions.set("also theirs", {
      Protocol: "email",
      Endpoint: "A@b.test",
      attributes: {},
    });
    await expect(sns.deploy(email)).rejects.toThrow("already has a subscript");
    expect(sns.writes()).toEqual([]);

    await sns.destroy();
    expect(sns.writes()).toEqual([]);
    expect(subscriptions.size).toBe(2);
  });

  it("tells two queues apart whose names only differ in case", async () => {
    subscriptions.set("also theirs", {
      Protocol: "sqs",
      Endpoint: queue.replace("orders", "Orders"),
      attributes: {},
    });
    await sns.deploy(base);
    expect(ours()).toMatchObject({ Endpoint: queue });
  });

  it("neither takes over nor deletes a subscription whose create lost its reply", async () => {
    sns.after.subscribe = () => {
      throw lostReply("sns", "Subscribe");
    };
    await expect(sns.deploy(base)).rejects.toThrow("socket hang up");
    delete sns.after.subscribe;

    await expect(sns.deploy(base)).rejects.toThrow("already has a subscript");
    await sns.destroy();
    expect(sns.writes()).toEqual([]);
    expect(ours()).toBeDefined();

    subscriptions.delete(`${TopicArn}:1`);
    await sns.deploy(base);
    await sns.destroy();
    expect([...subscriptions.keys()]).toEqual(["theirs"]);
  });

  it("subscribes the new endpoint before it deletes the old subscription", async () => {
    await sns.deploy(base);
    await sns.deploy({ ...base, Endpoint: `${queue}-2` });
    expect(sns.writes().map(([method]) => method)).toEqual([
      "subscribe",
      "unsubscribe",
    ]);
    expect([...subscriptions.keys()]).toEqual(["theirs", `${TopicArn}:2`]);
  });
});

it("says what to do when the recipient hasn't confirmed yet", async () => {
  const email = { ...base, Protocol: "email" as const, Endpoint: "a@b.test" };
  await sns.deploy(email);
  await expect(sns.deploy(email)).resolves.toBe("noop");

  await expect(sns.destroy()).rejects.toThrow("after 48 hours");
  delete ours()!.attributes.PendingConfirmation;
  await sns.destroy();
  expect([...subscriptions.keys()]).toEqual(["theirs"]);
});

it.each([
  [{ Protocol: "https" as any, Endpoint: "https://u:secret@b.test" }, "Proto"],
  [{ Protocol: "sms" as const, Endpoint: "+1 206 555 0100" }, "phone number"],
  [{ Protocol: "firehose" as const }, "needs SubscriptionRoleArn"],
  [{ SubscriptionRoleArn: "arn:aws:iam::123456789012:role/a" }, "only for the"],
  [{ Protocol: "lambda" as const, RawMessageDelivery: true }, "only for the"],
  [{ FilterPolicyScope: "MessageBody" as const }, "needs a FilterPolicy"],
  [{ FilterPolicy: { order: { kind: ["a"] } } }, "is nested"],
])("refuses %o before it calls SNS", async (params, message) => {
  await expect(sns.deploy({ ...base, ...params })).rejects.toThrow(message);
  expect(sns.writes()).toEqual([]);
});
