import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createPlan, createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { Queue } from "src/resources/queues";
import { R2Bucket, R2EventNotification } from "src/resources/r2";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over a
// queue, and in which order to delete resources, outside the operations.

type StoredQueue = { queue_name: string; settings: Record<string, unknown> };

const scope = { app: "shop", stage: "dev" };
const QueueName = "shop--dev--jobs";
const BucketName = "shop--dev--uploads";
const defaults = { delivery_delay: 0, message_retention_period: 345_600 };

let directory: string;
let runtime: NodeDurableRuntime;
let queues: Map<string, StoredQueue>;
let nextQueueId: number;
let bucketExists: boolean;
/** The ID of the queue that the bucket has a rule for. */
let notified: string | undefined;
let loseCreateReply: boolean;
/** Answers the first read of a new queue as if it didn't exist. */
let lagFirstRead: boolean;
let executions: number;

beforeEach(async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-queue-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: path.join(directory, "workflows.db"),
  });
  queues = new Map();
  nextQueueId = 0;
  bucketExists = false;
  notified = undefined;
  loseCreateReply = false;
  lagFirstRead = false;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) => {
    const { pathname, searchParams } = new URL(url);
    const json = body ? JSON.parse(body as string) : undefined;
    const rulesQueue = /\/configuration\/queues\/(.+)$/.exec(pathname)?.[1];
    if (rulesQueue) return answerRules(method, rulesQueue);
    if (pathname.includes("/r2/buckets")) return answerBucket(method);
    const id = pathname.split("/queues")[1]!.slice(1);
    return id
      ? answerQueue(method, id, json)
      : answerQueues(method, searchParams.get("name"), json);
  });
});

function answerQueues(method: string, name: string | null, json: any) {
  const named = [...queues].filter(
    ([, queue]) => queue.queue_name === (json?.queue_name ?? name),
  );
  if (method === "GET") {
    return ok(named.map(([queue_id, queue]) => ({ queue_id, ...queue })));
  }
  if (named.length > 0) {
    return fail(
      409,
      11009,
      `Queue name '${json.queue_name}' is already taken.`,
    );
  }
  const queue_id = String(++nextQueueId).padStart(32, "0");
  const queue = {
    queue_name: json.queue_name,
    settings: { ...defaults, ...json.settings },
  };
  queues.set(queue_id, queue);
  if (loseCreateReply) {
    loseCreateReply = false;
    throw new TypeError("lost response");
  }
  return ok({ queue_id, ...queue });
}

function answerQueue(method: string, id: string, json: any) {
  const queue = queues.get(id);
  if (!queue || lagFirstRead) {
    lagFirstRead = false;
    return fail(
      404,
      11000,
      `Queue '${id}' not found. Please verify it exists and try again.`,
    );
  }
  if (method === "PUT") {
    queue.queue_name = json.queue_name;
    queue.settings = { ...defaults, ...json.settings };
  }
  if (method === "DELETE") {
    if (notified === id) return fail(400, 11017, "The queue has R2 rules.");
    queues.delete(id);
  }
  return ok({ queue_id: id, ...queue });
}

function answerBucket(method: string) {
  const bucket = { name: BucketName, storage_class: "Standard" };
  if (method === "POST") bucketExists = true;
  if (!bucketExists) {
    return fail(404, 10006, "The specified bucket does not exist.");
  }
  if (method === "DELETE") bucketExists = false;
  return ok(bucket);
}

function answerRules(method: string, queue: string) {
  if (method === "PUT") {
    if (!queues.has(queue)) return fail(404, 11000, "Queue not found.");
    notified = queue;
    return ok();
  }
  if (method === "DELETE") {
    notified = undefined;
    return ok();
  }
  if (notified !== queue) {
    return fail(
      404,
      11015,
      `No event notification config found for bucket '${BucketName}': no configurations found for bucket.`,
    );
  }
  return ok({
    queueId: queue,
    rules: [{ ruleId: "r1", actions: ["PutObject"], prefix: "", suffix: "" }],
  });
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
    config = {} as Partial<ConstructorParameters<typeof Queue>[1]["config"]>,
    withNotification = false,
    replace = false,
  } = {},
) {
  const { resources } = await collectResourceGraph(
    () => {
      const queue = new Queue("queue:jobs", {
        config: { QueueName, ...config },
      });
      if (!withNotification) return;
      const bucket = new R2Bucket("bucket:uploads", {
        config: {
          BucketName,
          Jurisdiction: "default",
          StorageClass: "Standard",
        },
      });
      new R2EventNotification("bucket:uploads:notify", {
        config: {
          QueueId: queue.outputRef("QueueId"),
          Rules: [{ Actions: ["PutObject"] }],
        },
        dependencies: { bucket },
      });
    },
    { scope },
  );
  const registry = createResourceRegistry([
    Queue,
    R2Bucket,
    R2EventNotification,
  ]);
  const options = {
    runtime,
    resources,
    registry,
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  if (workflowId === "destroy") {
    await runHoldingDeployment({
      ...options,
      workflowId,
      params: { approval: "all" },
    });
    return;
  }
  const id = "cloudflare:queue:queue:jobs";
  const overrides = { replace: [{ id }], overrideLossProtection: [id] };
  // Deploy needs the instance hash that a plan of the replace prints.
  const instanceHash = async () => {
    const { nodes } = await createPlan({
      resources,
      registry,
      state: runtime.state,
      deploymentId: "shop:dev",
      overrides,
      ...scope,
    });
    return nodes.find((node) => node.id === id)!.instanceHash;
  };
  await runHoldingDeployment({
    ...options,
    workflowId,
    params: replace
      ? {
          approval: "all",
          overrides: {
            ...overrides,
            replace: [{ id, instanceHash: await instanceHash() }],
          },
        }
      : undefined,
  });
}

const writes = () =>
  calls
    .filter(({ method }) => method !== "GET")
    .map(
      ({ method, url }) =>
        `${method} ${new URL(url).pathname.split("/accounts/acc/")[1]}`,
    );

const only = () => {
  expect(queues.size).toBe(1);
  return [...queues.values()][0]!;
};

it("doesn't take over a queue that it didn't create, and destroy keeps it", async () => {
  queues.set("theirs", { queue_name: QueueName, settings: defaults });

  await expect(run("deploy")).rejects.toThrow(
    `already has a queue named ${QueueName}`,
  );
  await run("destroy");

  expect([...queues.keys()]).toEqual(["theirs"]);
});

it("records a queue whose create lost its response, and destroys it", async () => {
  loseCreateReply = true;

  await run("deploy");
  await run("deploy");
  expect(writes()).toEqual(["POST queues"]);

  await run("destroy");
  expect(queues.size).toBe(0);
});

it("reads a new queue again when Cloudflare doesn't find it at first", async () => {
  lagFirstRead = true;

  await run("deploy");

  expect(lagFirstRead).toBe(false);
  expect(writes()).toEqual(["POST queues"]);
});

it("changes nothing when the config sets the defaults, or leaves them out", async () => {
  await run("deploy");
  await run("deploy", { config: { DeliveryDelay: 0, DeliveryPaused: false } });
  await run("deploy");

  expect(writes()).toEqual(["POST queues"]);
});

it("sets a setting back to Cloudflare's default when it is removed from the config", async () => {
  await run("deploy", {
    config: {
      DeliveryDelay: 5,
      DeliveryPaused: true,
      MessageRetentionPeriod: 60,
    },
  });
  await run("deploy", { config: { DeliveryDelay: 5 } });

  expect(only().settings).toEqual({ ...defaults, delivery_delay: 5 });
});

it("sets back a name and settings that were changed outside notation", async () => {
  const config = { MessageRetentionPeriod: 60 };
  await run("deploy", { config });
  Object.assign(only(), {
    queue_name: "theirs",
    settings: {
      delivery_delay: 9,
      delivery_paused: true,
      message_retention_period: 90,
    },
  });

  await run("deploy", { config });

  expect(only()).toEqual({
    queue_name: QueueName,
    settings: { ...defaults, message_retention_period: 60 },
  });
});

it("doesn't replace the queue when the jurisdiction changes", async () => {
  await run("deploy");

  await expect(
    run("deploy", { config: { Jurisdiction: "eu" } }),
  ).rejects.toThrow(
    "the change would replace the queue and delete its messages",
  );

  expect(writes()).toEqual(["POST queues"]);
});

it("adds rules for the new queue, and deletes them before the queue on destroy", async () => {
  await run("deploy", { withNotification: true });
  expect([...queues.keys()]).toEqual([notified]);
  calls.length = 0;

  await run("deploy", { withNotification: true });
  expect(writes()).toEqual([]);

  await run("destroy", { withNotification: true });
  expect(queues.size).toBe(0);
  expect(notified).toBeUndefined();
});

it("deletes the rules before it replaces the queue, and adds them for the new queue", async () => {
  await run("deploy", { withNotification: true });
  const [before] = queues.keys();

  await run("deploy", { withNotification: true, replace: true });

  expect([...queues.keys()]).toEqual([notified]);
  expect(notified).not.toBe(before);
});
