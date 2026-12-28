import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createPlan, createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { Queue, QueueTags } from "src/resources/queues";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over
// tags, and in which order to delete resources, outside the operations.

const scope = { app: "shop", stage: "dev" };
const QueueName = "shop--dev--jobs";
const ours = { team: "platform", env: "dev" };
const theirs = { theirs: "1" };

type Tags = Record<string, string>;

let directory: string;
let runtime: NodeDurableRuntime;
/** The name of each queue, by its ID. */
let queues: Map<string, string>;
/** The tags of each queue that has tags, also of a deleted queue, by its ID. */
let tagsOf: Map<string, Tags>;
let nextId: number;
let losePutReply: boolean;
let executions: number;

beforeEach(async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-queue-tags-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: path.join(directory, "workflows.db"),
  });
  queues = new Map();
  tagsOf = new Map();
  nextId = 0;
  losePutReply = false;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) => {
    const { pathname, searchParams } = new URL(url);
    const json = body ? JSON.parse(body as string) : undefined;
    if (pathname.endsWith("/tags")) {
      const id = json?.resource_id ?? searchParams.get("resource_id");
      return answerTags(method, id, json);
    }
    const id = pathname.split("/queues/")[1];
    return id
      ? answerQueue(method, id)
      : answerQueues(method, searchParams.get("name"), json);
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
  const id = String(++nextId).padStart(32, "0");
  queues.set(id, json.queue_name);
  return ok(stored(id));
}

function answerQueue(method: string, id: string) {
  if (!queues.has(id)) {
    return fail(
      404,
      11000,
      `Queue '${id}' not found. Please verify it exists and try again.`,
    );
  }
  const queue = stored(id);
  // The tags stay, as Cloudflare keeps the tags of a deleted queue.
  if (method === "DELETE") queues.delete(id);
  return ok(queue);
}

function answerTags(method: string, id: string, json: any) {
  if (method === "DELETE") {
    tagsOf.delete(id);
    return new Response(null, { status: 204 });
  }
  if (method === "PUT") {
    tagsOf.set(id, json.tags);
    if (losePutReply) {
      losePutReply = false;
      throw new TypeError("lost response");
    }
  }
  return ok({
    type: "queue",
    id,
    name: queues.get(id) ?? "",
    tags: tagsOf.get(id) ?? {},
    etag: "v1:etag",
  });
}

afterEach(async () => {
  await runtime.close();
  await rm(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

type Options = { withTags?: boolean; Tags?: Tags; id?: string };

const registry = createResourceRegistry([Queue, QueueTags]);

const collect = ({
  withTags = true,
  Tags = ours,
  id = "queue:jobs:tags",
}: Options) =>
  collectResourceGraph(
    () => {
      const queue = new Queue("queue:jobs", { config: { QueueName } });
      if (!withTags) return;
      new QueueTags(id, {
        config: { QueueId: queue.outputRef("QueueId"), Tags },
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

async function run(
  workflowId: "deploy" | "destroy",
  { replace, ...options }: Options & { replace?: string } = {},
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
      : undefined,
  });
}

/** The requests that changed something, without the IDs. */
const writes = () =>
  calls
    .filter(({ method }) => method !== "GET")
    .map(({ method, url }) => {
      const { pathname } = new URL(url);
      return `${method} ${pathname.endsWith("/tags") ? "tags" : "queue"}`;
    });

const queueId = () => [...queues.keys()][0]!;

const tagsOfQueue = () => tagsOf.get(queueId());

it("plans the tags of a queue that doesn't exist yet, and then sets them once", async () => {
  expect(
    (await planOf()).map(({ id, decision }) => `${decision} ${id}`).sort(),
  ).toEqual([
    "create cloudflare:queue-tags:queue:jobs:tags",
    "create cloudflare:queue:queue:jobs",
  ]);

  await run("deploy");
  await run("deploy");
  await run("deploy", { Tags: { env: "dev", team: "platform" } });

  expect(tagsOfQueue()).toEqual(ours);
  expect(writes()).toEqual(["POST queue", "PUT tags"]);
});

it("replaces all tags in place when the config changes", async () => {
  await run("deploy");
  await run("deploy", { Tags: { env: "prod" } });

  expect(tagsOfQueue()).toEqual({ env: "prod" });
  expect(writes()).toEqual(["POST queue", "PUT tags", "PUT tags"]);
});

it("doesn't take over tags that were set outside notation, and destroy keeps them", async () => {
  await run("deploy", { withTags: false });
  const id = queueId();
  tagsOf.set(id, theirs);

  await expect(run("deploy")).rejects.toThrow(
    `The queue ${id} in the Cloudflare account acc already has tags.`,
  );
  await run("destroy", { withTags: false });

  expect(tagsOf.get(id)).toEqual(theirs);
});

it.each([
  ["changed", { ...ours, team: "theirs" }],
  ["added", { ...ours, extra: "1" }],
  ["deleted", {}],
])("sets back tags that were %s outside notation", async (_, drifted) => {
  await run("deploy");
  tagsOf.set(queueId(), drifted);

  await run("deploy");

  expect(tagsOfQueue()).toEqual(ours);
});

it("tags the new queue, and deletes the old tags, when the queue was deleted outside notation", async () => {
  await run("deploy");
  const old = queueId();
  queues.clear();

  await run("deploy");

  expect(queueId()).not.toBe(old);
  expect([...tagsOf]).toEqual([[queueId(), ours]]);
});

it("records a create that lost its response, and deletes the tags when the resource is removed", async () => {
  losePutReply = true;

  await run("deploy");
  await run("deploy");
  expect(writes()).toEqual(["POST queue", "PUT tags"]);

  await run("deploy", { withTags: false });
  expect(tagsOf.size).toBe(0);
  expect(queues.size).toBe(1);
});

it("fails when the id changes, and tags the queue for the new id after a deploy without the resource", async () => {
  const id = "queue:jobs:renamed";
  await run("deploy");

  await expect(run("deploy", { id })).rejects.toThrow(
    "If you changed the id of the queue's QueueTags, deploy without the resource, then add it with the new id and deploy again.",
  );
  expect(tagsOfQueue()).toEqual(ours);

  await run("deploy", { withTags: false });
  await run("deploy", { id });
  await run("deploy", { id });
  expect(tagsOfQueue()).toEqual(ours);
});

it("deletes the tags before it replaces or destroys the queue", async () => {
  await run("deploy");
  calls.length = 0;

  await run("deploy", { replace: "cloudflare:queue:queue:jobs" });
  expect(writes()).toEqual([
    "DELETE tags",
    "DELETE queue",
    "POST queue",
    "PUT tags",
  ]);
  expect(tagsOfQueue()).toEqual(ours);

  calls.length = 0;
  await run("destroy");
  expect(writes()).toEqual(["DELETE tags", "DELETE queue"]);
  expect(tagsOf.size).toBe(0);
});
