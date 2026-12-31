import { STSClient } from "@aws-sdk/client-sts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AwsError, AwsNetworkError } from "@notation/blueprints-aws-sns";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { Topic } from "src/resources/sns";
import { snsClient } from "src/resources/utils/aws-clients";

// These tests run whole deploys, because the engine decides what an
// interrupted create owns. SNS and STS are faked at their clients.

const scope = { app: "shop", stage: "dev" };
const theirs = "arn:aws:sns:us-west-2:123456789012:theirs";

type FakeTopic = {
  attributes: Record<string, string>;
  tags: Record<string, string>;
};
type TagList = { Key: string; Value: string }[];

let runtime: NodeDurableRuntime;
let topics: Map<string, FakeTopic>;
let writes: [method: string, input: Record<string, unknown>][];
let executions: number;
/** Runs when a deploy looks up a topic that the fake doesn't have. */
let onMissing: (arn: string) => void;
let loseCreateReply: boolean;

function notFound(call: string) {
  const details = { code: "NotFoundException", status: 404 };
  return new AwsError({
    service: "sns",
    call,
    message: "Topic does not exist",
    ...details,
    matched: { kind: "not found", ...details },
  });
}

const fromList = (tags: TagList) =>
  Object.fromEntries(tags.map(({ Key, Value }) => [Key, Value]));

const answers: Record<string, (input: any) => unknown> = {
  getTopicAttributes({ TopicArn }) {
    if (!topics.has(TopicArn)) onMissing(TopicArn);
    const topic = topics.get(TopicArn);
    if (!topic) throw notFound("GetTopicAttributes");
    return { Attributes: { TopicArn, DisplayName: "", ...topic.attributes } };
  },
  listTagsForResource: ({ ResourceArn }) => ({
    Tags: Object.entries(topics.get(ResourceArn)!.tags).map(([Key, Value]) => ({
      Key,
      Value,
    })),
  }),
  createTopic({ Name, Attributes, Tags }) {
    const TopicArn = `arn:aws:sns:us-west-2:123456789012:${Name}`;
    // As SNS does, returns a topic that exists instead of failing.
    if (!topics.has(TopicArn)) {
      topics.set(TopicArn, { attributes: Attributes, tags: fromList(Tags) });
    }
    if (loseCreateReply) {
      throw new AwsNetworkError({
        service: "sns",
        call: "CreateTopic",
        message: "socket hang up",
      });
    }
    return { TopicArn };
  },
  setTopicAttributes({ TopicArn, AttributeName, AttributeValue }) {
    const { attributes } = topics.get(TopicArn)!;
    if (AttributeValue === "") delete attributes[AttributeName];
    else attributes[AttributeName] = AttributeValue;
  },
  tagResource({ ResourceArn, Tags }) {
    Object.assign(topics.get(ResourceArn)!.tags, fromList(Tags));
  },
  untagResource({ ResourceArn, TagKeys }) {
    for (const key of TagKeys) delete topics.get(ResourceArn)!.tags[key];
  },
  deleteTopic({ TopicArn }) {
    topics.delete(TopicArn);
  },
};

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
  topics = new Map([[theirs, { attributes: {}, tags: {} }]]);
  writes = [];
  executions = 0;
  onMissing = () => {};
  loseCreateReply = false;
  for (const [method, answer] of Object.entries(answers)) {
    vi.spyOn(snsClient() as any, method).mockImplementation(
      async (input: any) => {
        if (!/^(get|list)/.test(method)) writes.push([method, input]);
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

async function run(
  workflowId: "deploy" | "destroy",
  config: ConstructorParameters<typeof Topic>[1] = {},
) {
  const { resources } = await collectResourceGraph(
    () => {
      new Topic("orders", config);
    },
    { scope },
  );
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([Topic]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({
        ...options,
        workflowId,
        params: { approval: "all" },
      }));
}

const ours = () => [...topics.keys()].filter((arn) => arn !== theirs);

it("puts back the defaults of what the config no longer sets", async () => {
  await run("deploy", {
    config: {
      FifoTopic: true,
      ContentBasedDeduplication: true,
      KmsMasterKeyId: "alias/orders",
      Tags: { team: "shop", stage: "dev" },
    },
  });
  const [arn] = ours();
  expect(arn).toMatch(/:shop--dev--orders-[0-9a-f]{8}\.fifo$/);
  expect(topics.get(arn!)).toEqual({
    attributes: {
      FifoTopic: "true",
      ContentBasedDeduplication: "true",
      KmsMasterKeyId: "alias/orders",
    },
    tags: { team: "shop", stage: "dev" },
  });
  writes = [];

  await run("deploy", { config: { FifoTopic: true, Tags: { team: "web" } } });
  expect(writes).toEqual([
    [
      "setTopicAttributes",
      { TopicArn: arn, AttributeName: "KmsMasterKeyId", AttributeValue: "" },
    ],
    [
      "setTopicAttributes",
      {
        TopicArn: arn,
        AttributeName: "ContentBasedDeduplication",
        AttributeValue: "false",
      },
    ],
    ["untagResource", { ResourceArn: arn, TagKeys: ["stage"] }],
    [
      "tagResource",
      { ResourceArn: arn, Tags: [{ Key: "team", Value: "web" }] },
    ],
  ]);
  writes = [];

  await run("deploy", { config: { FifoTopic: true, Tags: { team: "web" } } });
  expect(writes).toEqual([]);
});

it("doesn't take over or delete a topic that already has the name", async () => {
  onMissing = (arn) => topics.set(arn, { attributes: {}, tags: {} });

  await expect(run("deploy")).rejects.toThrow("already exists");
  expect(ours()).toHaveLength(1);

  await run("destroy");
  expect(ours()).toHaveLength(1);
  expect(writes).toEqual([]);
});

it("keeps a topic whose create lost its reply until someone deletes it", async () => {
  loseCreateReply = true;
  await expect(run("deploy")).rejects.toThrow("socket hang up");
  loseCreateReply = false;
  const [arn] = ours();

  await expect(run("deploy")).rejects.toThrow("already exists");
  await expect(run("destroy")).rejects.toThrow("Cannot confirm");
  expect(ours()).toEqual([arn]);

  topics.delete(arn!);
  await run("deploy");
  expect(ours()).toHaveLength(1);
  await run("destroy");
  expect(ours()).toEqual([]);
});
