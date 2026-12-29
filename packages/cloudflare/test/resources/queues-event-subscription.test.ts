import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import * as v from "valibot";
import { QueuesEventSubscription } from "src/resources/queues";
import { calls, fail, mockFetch, ok, type Call } from "../mock-api";

const QueueId = "3a696f8cc901470c9dc9c77178e6939c";
const API =
  "https://api.cloudflare.com/client/v4/accounts/acc/event_subscriptions/subscriptions";
const LIST = `${API}?queue_id=${QueueId}&per_page=100&order=created_at&direction=desc`;

const params = {
  AccountId: "acc",
  SubscriptionName: "shop--dev--orders",
  QueueId,
  Source: { Type: "workflows.workflow" as const, WorkflowName: "orders" },
  Events: ["instance.started", "instance.completed"],
  Enabled: true,
};
const key = { AccountId: "acc", SubscriptionId: "s1" };

const stored = {
  id: "s1",
  created_at: "2026-12-29T22:50:52.520Z",
  modified_at: "2026-12-29T22:50:52.520Z",
  name: params.SubscriptionName,
  enabled: true,
  // Cloudflare adds the name of the service.
  source: {
    name: "Workflows",
    type: "workflows.workflow",
    workflow_name: "orders",
  },
  destination: { type: "queues.queue", queue_id: QueueId },
  events: params.Events,
};

const subscription = new QueuesEventSubscription("events:orders", {
  config: {
    SubscriptionName: params.SubscriptionName,
    QueueId,
    Source: params.Source,
    Events: params.Events,
  },
});

/** An error answer without a code, as this API sends most of them. */
const refuse = (status: number, message: string) =>
  Response.json(
    { success: false, errors: [{ message }], result: null },
    { status },
  );

const hasSubscription = () =>
  refuse(
    405,
    "We currently do not support multiple subscriptions on the same resource.",
  );

const missingQueue = () =>
  fail(
    404,
    11000,
    `Queue '${QueueId}' not found. Please verify it exists and try again.`,
  );

const isList = (call: Call) => call.method === "GET";
const methods = () => calls.map(({ method }) => method);

const requests = () =>
  calls.map(({ method, url, body }) => ({
    request: `${method} ${url}`,
    ...(body ? { body: JSON.parse(body as string) } : {}),
  }));

const update = (changes: Partial<typeof params> = {}) =>
  subscription.update!(key, {} as any, { ...params, ...changes }, {
    ...key,
    ...params,
  } as any);

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  // Skips the waits between the lookups of a create with an unknown outcome.
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("create", () => {
  it("lists the queue's subscriptions, then creates one", async () => {
    mockFetch((call) => ok(isList(call) ? [] : stored));

    await expect(subscription.create(params)).resolves.toEqual({
      SubscriptionId: "s1",
    });
    expect(calls).toHaveLength(2);
    const list = new URL(calls[0]!.url);
    expect(Object.fromEntries(list.searchParams)).toEqual(
      Object.fromEntries(new URL(LIST).searchParams),
    );
    expect(requests()[1]).toEqual({
      request: `POST ${API}`,
      body: {
        name: params.SubscriptionName,
        enabled: true,
        events: params.Events,
        destination: { type: "queues.queue", queue_id: QueueId },
        source: { type: "workflows.workflow", workflow_name: "orders" },
      },
    });
  });

  it.each([
    [
      { Type: "workersBuilds.worker", WorkerName: "api" },
      { type: "workersBuilds.worker", worker_name: "api" },
    ],
    [
      { Type: "workers.script", ScriptTag: "tag" },
      { type: "workers.script", script_tag: "tag" },
    ],
    [
      { Type: "workersAi.model", ModelName: "@cf/m" },
      { type: "workersAi.model", model_name: "@cf/m" },
    ],
    [{ Type: "r2" }, { type: "r2" }],
  ] as const)("sends the source %o", async (Source, source) => {
    mockFetch((call) => ok(isList(call) ? [] : stored));

    await subscription.create({ ...params, Source });

    expect(requests()[1]!.body.source).toEqual(source);
  });

  it("doesn't take over a subscription that the source has already", async () => {
    mockFetch((call) => (isList(call) ? ok([]) : hasSubscription()));

    const error = await subscription.create(params).catch((e) => e);
    expect(error.message).toMatch(
      "The Cloudflare account acc already has an event subscription for the source workflows.workflow orders",
    );
    expect(error.constructor).toBe(Error);
    expect(methods()).toEqual(["GET", "POST"]);
  });

  it("tries again when Cloudflare doesn't find a new queue yet", async () => {
    mockFetch((call) => (isList(call) ? ok([]) : missingQueue()));

    const error = await subscription.create(params).catch((e) => e);
    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect(error.retryAfterMs).toBe(2_000);
  });

  it("fails with Cloudflare's message when the workflow doesn't exist", async () => {
    const message = "Resource does not exist on source workflows.workflow";
    mockFetch((call) => (isList(call) ? ok([]) : refuse(404, message)));

    const error = await subscription.create(params).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceOperationPendingError);
    expect(error.message).toBe(message);
  });

  it("says which events to check when Cloudflare refuses them", async () => {
    mockFetch((call) =>
      isList(call)
        ? ok([])
        : refuse(
            400,
            'Validation error: Unrecognized event types for source type at "events"',
          ),
    );

    await expect(
      subscription.create({ ...params, Events: ["instance.bogus"] }),
    ).rejects.toThrow(/has each of the Events \(instance\.bogus\)/);
  });

  it("returns the subscription that a create with an unknown outcome made", async () => {
    let created = false;
    mockFetch((call) => {
      if (isList(call)) return ok(created ? [stored] : []);
      created = true;
      throw new TypeError("lost response");
    });

    await expect(subscription.create(params)).resolves.toEqual({
      SubscriptionId: "s1",
    });
    expect(methods().filter((method) => method === "POST")).toHaveLength(1);
  });

  it.each([
    ["was listed before the create", stored, [stored]],
    ["has another name", { ...stored, name: "other" }, []],
    [
      "has another source",
      { ...stored, source: { ...stored.source, workflow_name: "other" } },
      [],
    ],
  ])(
    "doesn't claim a subscription that %s after losing the reply",
    async (_name, found, before) => {
      let posted = false;
      mockFetch((call) => {
        if (isList(call)) return ok(posted ? [found] : before);
        posted = true;
        throw new TypeError("lost response");
      });

      await expect(subscription.create(params)).rejects.toBeInstanceOf(
        ResourceCreationUnknownError,
      );
    },
  );
});

describe("creates for the same source", () => {
  // Cloudflare can answer the second of two POSTs at the same moment with a
  // server error, which leaves the outcome of the create unknown.
  it("wait for each other, so the second one fails and doesn't claim the first one's subscription", async () => {
    let posts = 0;
    let created = false;
    mockFetch(async (call) => {
      if (isList(call)) return ok(created ? [stored] : []);
      if (created) return hasSubscription();
      if (++posts > 1) return fail(500, 15000, "Unknown Internal Error");
      await new Promise((resolve) => setTimeout(resolve, 10));
      created = true;
      return ok(stored);
    });

    const [first, second] = await Promise.allSettled([
      subscription.create(params),
      subscription.create(params),
    ]);
    expect(first).toMatchObject({ value: { SubscriptionId: "s1" } });
    expect(second).toMatchObject({
      reason: { message: expect.stringContaining("already has an event") },
    });
  });
});

describe("read", () => {
  it("returns the params without the source", async () => {
    mockFetch(() => ok(stored));

    const { Source: _source, AccountId: _account, ...rest } = params;
    await expect(subscription.read!(key)).resolves.toEqual({ ...key, ...rest });
    expect(requests()).toEqual([{ request: `GET ${API}/s1` }]);
  });

  it("reports a missing subscription as not found", async () => {
    mockFetch(() => refuse(404, "No subscription with this ID"));

    await expect(subscription.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });
});

describe("update", () => {
  // The PATCH keeps what the request leaves out.
  it("sends every param except the source", async () => {
    mockFetch(() => ok(stored));

    await update({ Enabled: false });

    expect(requests()).toEqual([
      {
        request: `PATCH ${API}/s1`,
        body: {
          name: params.SubscriptionName,
          enabled: false,
          events: params.Events,
          destination: { type: "queues.queue", queue_id: QueueId },
        },
      },
    ]);
  });

  it("enables the subscription when the code doesn't set Enabled", async () => {
    mockFetch(() => ok(stored));

    await update({ Enabled: undefined });

    expect(requests()[0]!.body.enabled).toBe(true);
  });

  it("says which events to check when Cloudflare refuses them", async () => {
    mockFetch(() => refuse(400, "Missing required params"));

    await expect(update({ Events: ["instance.bogus"] })).rejects.toThrow(
      /Missing required params\. .*Events \(instance\.bogus\)/,
    );
  });

  it("tries again when Cloudflare doesn't find a new queue yet", async () => {
    mockFetch(missingQueue);

    await expect(update()).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
  });
});

describe("delete", () => {
  it.each([
    ["deletes the subscription", () => ok(stored)],
    [
      "succeeds when the subscription is gone",
      () => refuse(404, "No subscription with this ID"),
    ],
  ])("%s", async (_name, answer) => {
    mockFetch(answer);

    await subscription.delete(key, {} as any);
    expect(requests()).toEqual([{ request: `DELETE ${API}/s1` }]);
  });

  it("throws any other error", async () => {
    mockFetch(() => refuse(403, "Forbidden"));

    await expect(subscription.delete(key, {} as any)).rejects.toThrow(
      "Forbidden",
    );
  });
});

describe("schema", () => {
  const accepts = (
    field: "Source" | "Events" | "SubscriptionName",
    value: unknown,
  ) =>
    v.safeParse(subscription.schema[field].value as v.GenericSchema, value)
      .success;

  it.each([
    ["Source", { Type: "workflows.workflow" }],
    ["Source", { Type: "workflows.workflow", WorkerName: "api" }],
    ["Source", { Type: "r2", WorkflowName: "orders" }],
    ["Source", { Type: "stream" }],
    ["Events", []],
    ["SubscriptionName", ""],
    ["SubscriptionName", "x".repeat(257)],
  ] as const)("refuses the %s %o", (field, value) => {
    expect(accepts(field, value)).toBe(false);
  });

  it("accepts a source with its own selector", () => {
    expect(accepts("Source", params.Source)).toBe(true);
    expect(accepts("Source", { Type: "kv" })).toBe(true);
    expect(accepts("SubscriptionName", "x".repeat(256))).toBe(true);
  });
});
