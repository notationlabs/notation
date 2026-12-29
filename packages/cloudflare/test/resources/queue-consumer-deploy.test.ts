import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createPlan, createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { Queue, QueueConsumer } from "src/resources/queues";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over a
// consumer, what counts as a change, and in which order to delete resources,
// outside the operations.

type StoredConsumer = {
  consumer_id: string;
  type: "worker" | "http_pull";
  script?: string;
  dead_letter_queue?: string;
  settings: Record<string, unknown>;
};

const scope = { app: "shop", stage: "dev" };
const jobs = "shop--dev--jobs";
const failed = "shop--dev--failed";

let runtime: NodeDurableRuntime;
/** The name of each queue, by its ID. */
let queues: Map<string, string>;
/** The consumer of each queue that has one, by the queue's ID. */
let consumers: Map<string, StoredConsumer>;
let nextId: number;
let loseCreateReply: boolean;
/** How many calls for a queue's consumers answer that the queue doesn't exist. */
let missingQueueReplies: number;
/** How many reads after each write of a consumer return the state before it. */
let staleReads: number;
let stale: { reads: number; consumers: Map<string, StoredConsumer> };
let executions: number;

const newId = () => String(++nextId).padStart(32, "0");

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  queues = new Map();
  consumers = new Map();
  nextId = 0;
  loseCreateReply = false;
  missingQueueReplies = 0;
  staleReads = 0;
  stale = { reads: 0, consumers };
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) => {
    const { pathname, searchParams } = new URL(url);
    const json = body ? JSON.parse(body as string) : undefined;
    const [queue, collection, consumer] = pathname
      .split("/queues")[1]!
      .split("/")
      .slice(1);
    if (!queue) return answerQueues(method, searchParams.get("name"), json);
    if (!queues.has(queue) || (collection && missingQueueReplies-- > 0)) {
      return fail(
        404,
        11000,
        `Queue '${queue}' not found. Please verify it exists and try again.`,
      );
    }
    return collection
      ? answerConsumer(method, queue, consumer, json)
      : answerQueue(method, queue, json);
  });
});

const stored = (id: string) => ({
  queue_id: id,
  queue_name: queues.get(id),
  settings: { delivery_delay: 0, message_retention_period: 345_600 },
});

function answerQueues(method: string, name: string | null, json: any) {
  if (method === "GET") {
    const named = [...queues.keys()].filter((id) => queues.get(id) === name);
    return ok(named.map(stored));
  }
  const id = newId();
  queues.set(id, json.queue_name);
  return ok(stored(id));
}

function answerQueue(method: string, id: string, json: any) {
  if (method === "PUT") queues.set(id, json.queue_name);
  if (method === "DELETE") {
    const name = queues.get(id)!;
    const users = [...consumers.values()].filter(
      (consumer) => consumer.dead_letter_queue === name,
    );
    if (users.length > 0) {
      return fail(
        400,
        11005,
        `Cannot delete queue '${name}' that serves as dead letter queue for consumers.`,
      );
    }
    queues.delete(id);
    consumers.delete(id);
    return ok();
  }
  return ok(stored(id));
}

/** The consumer that Cloudflare stores for a POST or a PUT. */
const fromRequest = (id: string, json: any): StoredConsumer => ({
  consumer_id: id,
  type: json.type,
  ...(json.script_name && { script: json.script_name }),
  ...(json.dead_letter_queue && { dead_letter_queue: json.dead_letter_queue }),
  settings: {
    batch_size: 10,
    max_retries: 3,
    retry_delay: 0,
    max_wait_time_ms: 5000,
    ...(json.type === "http_pull" && { visibility_timeout_ms: 30_000 }),
    ...json.settings,
  },
});

const missingConsumer = (id: string) =>
  fail(
    404,
    11006,
    `Queue consumer '${id}' not found. Please make sure it exists and try again.`,
  );

function answerConsumer(
  method: string,
  queue: string,
  id: string | undefined,
  json: any,
) {
  if (method === "GET") {
    const visible = stale.reads-- > 0 ? stale.consumers : consumers;
    const consumer = visible.get(queue);
    if (!id) return ok(consumer ? [consumer] : []);
    return consumer?.consumer_id === id ? ok(consumer) : missingConsumer(id);
  }
  stale = { reads: staleReads, consumers: new Map(consumers) };
  const consumer = consumers.get(queue);
  if (!id) {
    if (consumer) {
      return fail(
        400,
        11004,
        `Queue '${queues.get(queue)}' (UUID '${queue}') already has a consumer.`,
      );
    }
    const created = fromRequest(newId(), json);
    consumers.set(queue, created);
    if (loseCreateReply) {
      loseCreateReply = false;
      throw new TypeError("lost response");
    }
    return ok(created);
  }
  if (consumer?.consumer_id !== id) return missingConsumer(id);
  if (method === "DELETE") consumers.delete(queue);
  if (method === "PUT") consumers.set(queue, fromRequest(id, json));
  return ok(consumers.get(queue) ?? null);
}

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

type Config = Partial<ConstructorParameters<typeof QueueConsumer>[1]["config"]>;

type Options = {
  config?: Config;
  /** Declares the dead-letter queue and connects it to the consumer. */
  deadLetters?: boolean;
  withConsumer?: boolean;
};

const registry = createResourceRegistry([Queue, QueueConsumer]);

const collect = ({
  config = { Type: "worker", ScriptName: "api" },
  deadLetters = false,
  withConsumer = true,
}: Options) =>
  collectResourceGraph(
    () => {
      const queue = new Queue("queue:jobs", { config: { QueueName: jobs } });
      const dlq = deadLetters
        ? new Queue("queue:failed", { config: { QueueName: failed } })
        : undefined;
      if (!withConsumer) return;
      new QueueConsumer("consumer:jobs", {
        config: {
          Type: "http_pull",
          QueueId: queue.outputRef("QueueId"),
          ...(dlq && { DeadLetterQueue: dlq.outputRef("QueueName") }),
          ...config,
        },
      });
    },
    { scope },
  );

async function planOf(options: Options, replace: string[] = []) {
  const { resources } = await collect(options);
  const { nodes } = await createPlan({
    resources,
    registry,
    state: runtime.state,
    deploymentId: "shop:dev",
    overrides: {
      replace: replace.map((id) => ({ id })),
      overrideLossProtection: replace,
    },
    ...scope,
  });
  return nodes;
}

const decisions = async (options: Options = {}) =>
  Object.fromEntries(
    (await planOf(options)).map(({ id, decision }) => [id, decision]),
  );

async function run(
  workflowId: "deploy" | "destroy",
  {
    replace,
    approval,
    ...options
  }: Options & { replace?: string; approval?: "all" } = {},
) {
  const { resources } = await collect(options);
  const common = {
    runtime,
    resources,
    registry,
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  if (workflowId === "destroy") {
    await runHoldingDeployment({
      ...common,
      workflowId,
      params: { approval: "all" },
    });
    return;
  }
  // Deploy needs the instance hash that a plan of the replace prints.
  const instanceHash =
    replace &&
    (await planOf(options, [replace])).find(({ id }) => id === replace)!
      .instanceHash;
  await runHoldingDeployment({
    ...common,
    workflowId,
    params: replace
      ? {
          approval: "all",
          overrides: {
            replace: [{ id: replace, instanceHash }],
            overrideLossProtection: [replace],
          },
        }
      : { approval },
  });
}

/** The requests that changed something, without the IDs. */
const writes = () =>
  calls
    .filter(({ method }) => method !== "GET")
    .map(({ method, url }) => {
      const [, queue, collection] = new URL(url).pathname
        .split("/queues")[1]!
        .split("/");
      return `${method} ${collection ? "consumer" : queue ? "queue" : "queues"}`;
    });

const queueNamed = (name: string) =>
  [...queues.keys()].find((id) => queues.get(id) === name)!;

const consumerOfJobs = () => consumers.get(queueNamed(jobs))!;

it("plans a consumer of a queue that doesn't exist yet, and refuses a param of the other type", async () => {
  expect(await decisions({ deadLetters: true })).toEqual({
    "cloudflare:queue:queue:jobs": "create",
    "cloudflare:queue:queue:failed": "create",
    "cloudflare:queue-consumer:consumer:jobs": "create",
  });
  await expect(
    decisions({ config: { Type: "http_pull", MaxConcurrency: 1 } }),
  ).rejects.toThrow(
    "A queue consumer of the type http_pull can't have MaxConcurrency",
  );
  expect(writes()).toEqual([]);
});

it("doesn't take over a consumer that it didn't create, and destroy keeps it", async () => {
  await run("deploy", { withConsumer: false });
  const queue = queueNamed(jobs);
  consumers.set(queue, fromRequest("theirs", { type: "http_pull" }));

  await expect(run("deploy")).rejects.toThrow(
    `The queue ${queue} in the Cloudflare account acc already has a consumer`,
  );
  await run("deploy", { withConsumer: false });

  expect(consumerOfJobs().consumer_id).toBe("theirs");
});

it("records a consumer whose create lost its response, and deletes it", async () => {
  loseCreateReply = true;

  await run("deploy");
  await run("deploy");
  expect(writes()).toEqual(["POST queues", "POST consumer"]);

  await run("deploy", { withConsumer: false });
  expect(consumers.size).toBe(0);
});

it.each<[string, Config, Config]>([
  [
    "worker",
    { Type: "worker", ScriptName: "api" },
    {
      DeadLetterQueue: null,
      BatchSize: 10,
      MaxRetries: 3,
      RetryDelay: 0,
      MaxConcurrency: null,
      MaxWaitTimeMs: 5000,
    },
  ],
  [
    "http_pull",
    { Type: "http_pull" },
    {
      DeadLetterQueue: null,
      BatchSize: 10,
      MaxRetries: 3,
      RetryDelay: 0,
      VisibilityTimeoutMs: 30_000,
    },
  ],
])(
  "changes nothing when the config of a %s consumer sets the defaults, or leaves them out",
  async (_type, config, defaults) => {
    await run("deploy", { config });
    await run("deploy", { config: { ...config, ...defaults } });
    await run("deploy", { config });

    expect(writes()).toEqual(["POST queues", "POST consumer"]);
  },
);

it("sets back what changed outside notation, also what the config leaves out", async () => {
  await run("deploy");
  const before = structuredClone(consumerOfJobs());
  consumers.set(queueNamed(jobs), {
    ...before,
    dead_letter_queue: "theirs",
    settings: { ...before.settings, max_concurrency: 7, max_wait_time_ms: 1 },
  });
  expect(await decisions()).toMatchObject({
    "cloudflare:queue-consumer:consumer:jobs": "drift-update",
  });

  await run("deploy");

  expect(consumerOfJobs()).toEqual(before);
});

it("replaces the consumer when its Worker or type changes", async () => {
  await run("deploy");
  calls.length = 0;

  await run("deploy", { config: { Type: "worker", ScriptName: "other" } });
  expect(consumerOfJobs()).toMatchObject({ type: "worker", script: "other" });
  await run("deploy", { config: { Type: "http_pull" } });
  expect(consumerOfJobs().type).toBe("http_pull");

  const replace = ["DELETE consumer", "POST consumer"];
  expect(writes()).toEqual([...replace, ...replace]);
});

// Cloudflare's reads can show the state before a write for a while.
it("creates a consumer that the first read after the create misses", async () => {
  staleReads = 1;

  await run("deploy");
  await run("deploy");

  expect(writes()).toEqual(["POST queues", "POST consumer"]);
  expect(await decisions()).toMatchObject({
    "cloudflare:queue-consumer:consumer:jobs": "noop",
  });
});

it("waits for a new queue that Cloudflare doesn't find yet", async () => {
  missingQueueReplies = 1;

  await run("deploy");

  expect(writes()).toEqual(["POST queues", "POST consumer"]);
  expect(consumerOfJobs().script).toBe("api");
});

it("replaces a consumer that Cloudflare still lists after its delete", async () => {
  await run("deploy");
  staleReads = 1;
  calls.length = 0;

  await run("deploy", { config: { Type: "http_pull" } });

  expect(writes()).toEqual(["DELETE consumer", "POST consumer"]);
  expect(consumerOfJobs().type).toBe("http_pull");
});

it("plans no change when a read right after an update returns the old settings", async () => {
  const config: Config = { Type: "http_pull", BatchSize: 5 };
  await run("deploy", { config: { Type: "http_pull" } });
  staleReads = 2; // The read of the deploy, and the read of the plan.

  await run("deploy", { config });

  expect(await decisions({ config })).toMatchObject({
    "cloudflare:queue-consumer:consumer:jobs": "noop",
  });
});

it("creates the consumer again when its queue was deleted outside notation", async () => {
  await run("deploy");
  queues.clear();
  consumers.clear();

  await run("deploy");

  expect(consumerOfJobs().script).toBe("api");
});

it("removes the dead-letter queue from the consumer before it deletes that queue", async () => {
  await run("deploy", { deadLetters: true });
  expect(consumerOfJobs().dead_letter_queue).toBe(failed);
  calls.length = 0;

  await run("deploy", { approval: "all" });

  expect(consumerOfJobs()).not.toHaveProperty("dead_letter_queue");
  expect(writes()).toEqual(["PUT consumer", "DELETE queue"]);
});

it.each(["cloudflare:queue:queue:jobs", "cloudflare:queue:queue:failed"])(
  "deletes the consumer before it replaces %s, and creates it again",
  async (replace) => {
    await run("deploy", { deadLetters: true });
    calls.length = 0;

    await run("deploy", { deadLetters: true, replace });

    expect(writes()).toEqual([
      "DELETE consumer",
      "DELETE queue",
      "POST queues",
      "POST consumer",
    ]);
    expect(consumerOfJobs().dead_letter_queue).toBe(failed);
    await run("destroy", { deadLetters: true });
    expect(queues.size).toBe(0);
  },
);
