import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createPlan, createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { Queue, QueuesEventSubscription } from "src/resources/queues";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over a
// subscription, what counts as a change, and in which order to delete
// resources, outside the operations.

type StoredSubscription = {
  id: string;
  name: string;
  enabled: boolean;
  events: string[];
  source: { type: string; workflow_name: string };
  destination: { type: string; queue_id: string };
};

const scope = { app: "shop", stage: "dev" };
const subscriptionId = "cloudflare:queues-event-subscription:events:orders";

let runtime: NodeDurableRuntime;
/** The name of each queue, by its ID. */
let queues: Map<string, string>;
let subscriptions: Map<string, StoredSubscription>;
let nextId: number;
let loseCreateReply: boolean;
/** How many writes of a subscription answer that the queue doesn't exist. */
let missingQueueReplies: number;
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
  subscriptions = new Map();
  nextId = 0;
  loseCreateReply = false;
  missingQueueReplies = 0;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) => {
    const { pathname, searchParams } = new URL(url);
    const json = body ? JSON.parse(body as string) : undefined;
    const id = pathname.split("/")[pathname.includes("/queues") ? 6 : 7];
    return pathname.includes("/queues")
      ? answerQueue(method, id, searchParams.get("name"), json)
      : answerSubscription(method, id, searchParams.get("queue_id"), json);
  });
});

function answerQueue(
  method: string,
  id: string | undefined,
  name: string | null,
  json: any,
) {
  const stored = (queue: string) => ({
    queue_id: queue,
    queue_name: queues.get(queue),
    settings: { delivery_delay: 0, message_retention_period: 345_600 },
  });
  if (!id && method === "GET") {
    return ok(
      [...queues.keys()].filter((q) => queues.get(q) === name).map(stored),
    );
  }
  if (!id) {
    const created = newId();
    queues.set(created, json.queue_name);
    return ok(stored(created));
  }
  if (!queues.has(id)) return missingQueue(id);
  if (method === "DELETE") {
    queues.delete(id);
    return ok();
  }
  return ok(stored(id));
}

const missingQueue = (id: string) =>
  fail(
    404,
    11000,
    `Queue '${id}' not found. Please verify it exists and try again.`,
  );

const refuse = (status: number, message: string) =>
  Response.json(
    { success: false, errors: [{ message }], result: null },
    { status },
  );

function answerSubscription(
  method: string,
  id: string | undefined,
  queue: string | null,
  json: any,
) {
  if (!id && method === "GET") {
    return ok(
      [...subscriptions.values()]
        .filter(({ destination }) => destination.queue_id === queue)
        .reverse(),
    );
  }
  if (json && missingQueueReplies-- > 0) {
    return missingQueue(json.destination.queue_id);
  }
  if (!id) {
    const taken = [...subscriptions.values()].some(
      ({ source }) => source.workflow_name === json.source.workflow_name,
    );
    if (taken) {
      return refuse(
        405,
        "We currently do not support multiple subscriptions on the same resource.",
      );
    }
    const created = newId();
    subscriptions.set(created, {
      ...json,
      id: created,
      source: { ...json.source, name: "Workflows" },
    });
    if (loseCreateReply) {
      loseCreateReply = false;
      throw new TypeError("lost response");
    }
    return ok(subscriptions.get(created));
  }
  const stored = subscriptions.get(id);
  if (!stored) return refuse(404, "No subscription with this ID");
  if (method === "DELETE") subscriptions.delete(id);
  if (method === "PATCH") subscriptions.set(id, { ...stored, ...json });
  return ok(subscriptions.get(id) ?? stored);
}

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

type Options = {
  workflow?: string;
  events?: string[];
  enabled?: boolean;
  id?: string;
  withSubscription?: boolean;
};

const registry = createResourceRegistry([Queue, QueuesEventSubscription]);

const collect = ({
  workflow = "orders",
  events = ["instance.started"],
  enabled,
  id = "events:orders",
  withSubscription = true,
}: Options) =>
  collectResourceGraph(
    () => {
      const queue = new Queue("queue:events", {
        config: { QueueName: "shop--dev--events" },
      });
      if (!withSubscription) return;
      new QueuesEventSubscription(id, {
        config: {
          SubscriptionName: "shop--dev--orders",
          QueueId: queue.outputRef("QueueId"),
          Source: { Type: "workflows.workflow", WorkflowName: workflow },
          Events: events,
          Enabled: enabled,
        },
      });
    },
    { scope },
  );

async function planOf(options: Options = {}, replace: string[] = []) {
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

const decision = async (options: Options = {}) =>
  (await planOf(options)).find(({ id }) => id === subscriptionId)!.decision;

async function run(
  workflowId: "deploy" | "destroy",
  { replace, ...options }: Options & { replace?: string } = {},
) {
  const { resources } = await collect(options);
  // Deploy needs the instance hash that a plan of the replace prints.
  const instanceHash =
    replace &&
    (await planOf(options, [replace])).find(({ id }) => id === replace)!
      .instanceHash;
  await runHoldingDeployment({
    runtime,
    resources,
    registry,
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
    workflowId,
    params: {
      approval: "all",
      ...(replace && {
        overrides: {
          replace: [{ id: replace, instanceHash }],
          overrideLossProtection: [replace],
        },
      }),
    },
  } as Parameters<typeof runHoldingDeployment>[0]);
}

/** The requests that changed something, without the IDs. */
const writes = () =>
  calls
    .filter(({ method }) => method !== "GET")
    .map(
      ({ method, url }) =>
        `${method} ${url.includes("/queues") ? "queue" : "subscription"}`,
    );

const only = () => {
  expect(subscriptions.size).toBe(1);
  return [...subscriptions.values()][0]!;
};

it("creates a subscription for a new queue, and then changes nothing", async () => {
  expect(await decision()).toBe("create");
  await run("deploy");
  await run("deploy", { enabled: true });

  expect(writes()).toEqual(["POST queue", "POST subscription"]);
  expect(only()).toMatchObject({
    enabled: true,
    destination: { queue_id: [...queues.keys()][0] },
  });
  expect(await decision()).toBe("noop");
});

it("changes the events in place, and enables the subscription again when the code no longer disables it", async () => {
  await run("deploy", { enabled: false });
  const { id } = only();
  await run("deploy", { events: ["instance.completed"] });

  expect(only()).toMatchObject({
    id,
    events: ["instance.completed"],
    enabled: true,
  });
});

it("sets back what changed outside notation, and creates a deleted subscription again", async () => {
  await run("deploy");
  const before = only();
  subscriptions.set(before.id, {
    ...before,
    name: "other",
    enabled: false,
    events: ["instance.errored"],
  });
  expect(await decision()).toBe("drift-update");
  await run("deploy");
  expect(only()).toEqual(before);

  subscriptions.clear();
  expect(await decision()).toBe("drift-recreate");
  await run("deploy");
  expect(only()).toEqual({ ...before, id: expect.any(String) });
});

it("replaces the subscription when its source changes", async () => {
  await run("deploy");
  calls.length = 0;
  await run("deploy", { workflow: "invoices" });

  expect(writes()).toEqual(["DELETE subscription", "POST subscription"]);
  expect(only().source.workflow_name).toBe("invoices");
});

it("moves the subscription to the new queue when the queue is replaced", async () => {
  await run("deploy");
  const { id } = only();
  calls.length = 0;
  await run("deploy", { replace: "cloudflare:queue:queue:events" });

  expect(writes()).toEqual([
    "DELETE queue",
    "POST queue",
    "PATCH subscription",
  ]);
  expect(only()).toMatchObject({
    id,
    destination: { queue_id: [...queues.keys()][0] },
  });
});

it("doesn't take over a subscription that it didn't create, and destroy keeps it", async () => {
  await run("deploy", { withSubscription: false });
  const theirs: StoredSubscription = {
    id: "theirs",
    name: "shop--dev--orders",
    enabled: true,
    events: ["instance.started"],
    source: { type: "workflows.workflow", workflow_name: "orders" },
    destination: { type: "queues.queue", queue_id: [...queues.keys()][0]! },
  };
  subscriptions.set(theirs.id, theirs);

  await expect(run("deploy")).rejects.toThrow(
    "already has an event subscription for the source workflows.workflow orders",
  );
  await run("destroy", { withSubscription: false });

  expect(only()).toEqual(theirs);
});

it("records a subscription whose create lost its response, and deletes it", async () => {
  loseCreateReply = true;
  await run("deploy");
  await run("deploy");
  expect(writes()).toEqual(["POST queue", "POST subscription"]);

  await run("deploy", { withSubscription: false });
  expect(subscriptions.size).toBe(0);
});

it("waits for a new queue that Cloudflare doesn't find yet", async () => {
  missingQueueReplies = 1;
  await run("deploy");

  expect(only().source.workflow_name).toBe("orders");
});

it("deletes the subscription before the queue on destroy", async () => {
  await run("deploy");
  calls.length = 0;
  await run("destroy");

  expect(writes()).toEqual(["DELETE subscription", "DELETE queue"]);
});
