import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { R2Bucket, R2EventNotification } from "src/resources/r2";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over
// rules outside the resource's `create`.

type ApiRule = {
  actions: string[];
  prefix?: string;
  suffix?: string;
  description?: string;
};

const scope = { app: "shop", stage: "dev" };
const BucketName = "shop--dev--uploads";
const jobs = "a".repeat(32);
const audit = "b".repeat(32);
const theirs = { actions: ["CopyObject"], prefix: "theirs/" };

// In another order than the standard form, and with an empty value.
const Rules = [
  { Actions: ["PutObject", "CopyObject"], Prefix: "in/", Description: "" },
  { Actions: ["DeleteObject"], Suffix: ".png" },
];
const ours = [
  { actions: ["CopyObject", "PutObject"], prefix: "in/", suffix: "" },
  { actions: ["DeleteObject"], prefix: "", suffix: ".png" },
];

let directory: string;
let runtime: NodeDurableRuntime;
let bucketExists: boolean;
let rules: Record<string, (ApiRule & { ruleId: string })[]>;
let nextRuleId: number;
let losePutReply: boolean;
let failPut: boolean;
let executions: number;

beforeEach(async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-notification-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: path.join(directory, "workflows.db"),
  });
  bucketExists = false;
  rules = {};
  nextRuleId = 0;
  losePutReply = false;
  failPut = false;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) => {
    if (url.endsWith("/configuration")) return answerAllRules();
    const queue = /\/configuration\/queues\/(.+)$/.exec(url)?.[1];
    return queue
      ? answerRules(method, queue, body as string | undefined)
      : answerBucket(method);
  });
});

function answerBucket(method: string) {
  const bucket = { name: BucketName, storage_class: "Standard" };
  if (method === "POST") {
    bucketExists = true;
    return ok(bucket);
  }
  if (!bucketExists) {
    return fail(404, 10006, "The specified bucket does not exist.");
  }
  if (method === "DELETE") {
    if (Object.values(rules).some((list) => list.length > 0)) {
      return fail(409, 10034, "The bucket has event notification rules.");
    }
    bucketExists = false;
  }
  return ok(bucket);
}

function addRules(queue: string, added: ApiRule[]) {
  rules[queue] = [
    ...(rules[queue] ?? []),
    ...added.map((rule) => ({
      prefix: "",
      suffix: "",
      ...rule,
      ruleId: `rule-${++nextRuleId}`,
    })),
  ];
}

const noRules = () =>
  fail(
    404,
    11015,
    `No event notification config found for bucket '${BucketName}': no configurations found for bucket.`,
  );

function answerAllRules() {
  const queues = Object.entries(rules)
    .filter(([, list]) => list.length > 0)
    .map(([queueId, list]) => ({ queueId, queueName: "jobs", rules: list }));
  return queues.length > 0 ? ok({ bucketName: BucketName, queues }) : noRules();
}

function answerRules(method: string, queue: string, body?: string) {
  if (!bucketExists) {
    return fail(
      400,
      10085,
      `R2 bucket '${BucketName}' not found. Verify the bucket exists in your account and that the bucket_name in your configuration is correct.`,
    );
  }
  if (method === "PUT") {
    if (failPut) {
      failPut = false;
      return fail(
        500,
        11019,
        `Failed to upload event notification config for bucket '${BucketName}' and queue 'jobs': unknown event notification configuration status 500.`,
      );
    }
    addRules(queue, JSON.parse(body!).rules);
    if (losePutReply) {
      losePutReply = false;
      throw new TypeError("lost response");
    }
    return ok();
  }
  if (method === "DELETE") {
    const ids: string[] | undefined = body && JSON.parse(body).ruleIds;
    rules[queue] = (rules[queue] ?? []).filter(
      ({ ruleId }) => ids && !ids.includes(ruleId),
    );
    return ok();
  }
  if (!rules[queue]?.length) return noRules();
  return ok({ queueId: queue, queueName: "jobs", rules: rules[queue] });
}

afterEach(async () => {
  await runtime.close();
  await rm(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(
  workflowId: "deploy" | "destroy",
  {
    id = "bucket:uploads:notify",
    queue = jobs as string | undefined,
    config = Rules as object[],
  } = {},
) {
  const { resources } = await collectResourceGraph(
    () => {
      const bucket = new R2Bucket("bucket:uploads", {
        config: {
          BucketName,
          Jurisdiction: "default",
          StorageClass: "Standard",
        },
      });
      if (!queue) return;
      new R2EventNotification(id, {
        config: { QueueId: queue, Rules: config as any },
        dependencies: { bucket },
      });
    },
    { scope },
  );
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([R2Bucket, R2EventNotification]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({ ...options, workflowId }));
}

const without = { queue: "" };

const rulesOf = (queue: string) =>
  (rules[queue] ?? []).map(({ ruleId, ...rule }) => rule);

const ruleWrites = () =>
  calls
    .filter(({ method, url }) => method !== "GET" && url.includes("/queues/"))
    .map(({ method }) => method);

it("doesn't take over rules that were set outside notation", async () => {
  await run("deploy", without);
  addRules(jobs, [theirs]);

  await expect(run("deploy")).rejects.toThrow(
    "already has event notification rules for the queue",
  );

  expect(rulesOf(jobs)).toEqual([{ ...theirs, suffix: "" }]);
});

it("changes nothing when the config is the same in another order and form", async () => {
  await run("deploy");
  expect(rulesOf(jobs)).toEqual(ours);

  await run("deploy");
  await run("deploy", {
    queue: "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA",
    config: [
      { Actions: ["DeleteObject"], Prefix: "", Suffix: ".png" },
      { Actions: ["CopyObject", "PutObject"], Prefix: "in/" },
    ],
  });

  expect(ruleWrites()).toEqual(["PUT"]);
});

it("keeps a rule that doesn't change on update", async () => {
  await run("deploy");
  const kept = rules[jobs]![1];

  await run("deploy", {
    config: [{ ...Rules[0], Description: "Uploads" }, Rules[1]!],
  });

  expect(rules[jobs]).toEqual([
    kept,
    { ...ours[0], description: "Uploads", ruleId: "rule-3" },
  ]);
});

it("sets back rules that were changed outside notation", async () => {
  await run("deploy");
  rules[jobs]!.shift();
  addRules(jobs, [theirs]);

  await run("deploy");

  expect(rulesOf(jobs)).toEqual(expect.arrayContaining(ours));
  expect(rulesOf(jobs)).toHaveLength(2);
});

it("adds the rules on the next deploy after an update that failed between its calls", async () => {
  await run("deploy");
  const config = [{ Actions: ["PutObject"] }];
  failPut = true;

  await expect(run("deploy", { config })).rejects.toThrow("Failed to upload");
  expect(rulesOf(jobs)).toEqual([]);

  await run("deploy", { config });
  expect(rulesOf(jobs)).toEqual([
    { actions: ["PutObject"], prefix: "", suffix: "" },
  ]);
});

it("moves the rules when the queue changes", async () => {
  await run("deploy");
  await run("deploy", { queue: audit });

  expect(rulesOf(jobs)).toEqual([]);
  expect(rulesOf(audit)).toEqual(ours);
});

it("records rules whose create lost its response, and deletes them when the resource is removed", async () => {
  losePutReply = true;

  await run("deploy");
  await run("deploy");
  expect(rulesOf(jobs)).toEqual(ours);

  await run("deploy", without);
  expect(rulesOf(jobs)).toEqual([]);
  expect(bucketExists).toBe(true);
});

it("fails when the id changes, and adds the rules for the new id after a deploy without the resource", async () => {
  const id = "bucket:uploads:renamed";
  await run("deploy");

  await expect(run("deploy", { id })).rejects.toThrow(
    "If you changed the id of the R2EventNotification, deploy without the resource, then add it with the new id and deploy again.",
  );
  expect(rulesOf(jobs)).toEqual(ours);

  await run("deploy", without);
  await run("deploy", { id });
  expect(rulesOf(jobs)).toEqual(ours);
});

it("deletes the rules before the bucket on destroy", async () => {
  await run("deploy");
  await run("destroy");

  expect(rulesOf(jobs)).toEqual([]);
  expect(bucketExists).toBe(false);
});
