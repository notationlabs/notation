import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { QueueConsumer } from "src/resources/queues";
import { calls, fail, mockFetch, ok, type Call } from "../mock-api";

const QueueId = "3a696f8cc901470c9dc9c77178e6939c";
const API = `https://api.cloudflare.com/client/v4/accounts/acc/queues/${QueueId}/consumers`;

const workerParams = {
  AccountId: "acc",
  QueueId,
  Type: "worker" as const,
  ScriptName: "shop--dev--jobs",
};
const pullParams = { AccountId: "acc", QueueId, Type: "http_pull" as const };
const key = { AccountId: "acc", QueueId, ConsumerId: "c1" };

const storedWorker = {
  consumer_id: "c1",
  queue_id: QueueId,
  type: "worker",
  script: workerParams.ScriptName,
  settings: {
    batch_size: 10,
    max_retries: 3,
    max_wait_time_ms: 5000,
    retry_delay: 0,
  },
};
const storedPull = {
  consumer_id: "c1",
  queue_id: QueueId,
  type: "http_pull",
  settings: {
    batch_size: 10,
    max_retries: 3,
    max_wait_time_ms: 5000,
    visibility_timeout_ms: 30_000,
    retry_delay: 0,
  },
};

const consumer = new QueueConsumer("consumer:jobs", {
  config: {
    QueueId,
    Type: "worker",
    ScriptName: workerParams.ScriptName,
  },
});

const isList = (call: Call) => call.method === "GET" && call.url === API;

const requests = () =>
  calls.map(({ method, url, body }) => ({
    request: `${method} ${url}`,
    ...(body ? { body: JSON.parse(body as string) } : {}),
  }));

const hasConsumer = () =>
  fail(
    400,
    11004,
    `Queue 'shop--dev--jobs' (UUID '${QueueId}') already has a consumer.`,
  );

const missingQueue = () =>
  fail(
    404,
    11000,
    `Queue '${QueueId}' not found. Please verify it exists and try again.`,
  );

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
  it("lists the queue's consumers, then attaches the Worker", async () => {
    mockFetch((call) => (isList(call) ? ok([]) : ok(storedWorker)));

    await expect(
      consumer.create({
        ...workerParams,
        DeadLetterQueue: "shop--dev--failed",
        BatchSize: 5,
        MaxRetries: 0,
        RetryDelay: 9,
        MaxConcurrency: 2,
        MaxWaitTimeMs: 100,
      }),
    ).resolves.toEqual({ ConsumerId: "c1" });

    expect(requests()).toEqual([
      { request: `GET ${API}` },
      {
        request: `POST ${API}`,
        body: {
          type: "worker",
          script_name: workerParams.ScriptName,
          dead_letter_queue: "shop--dev--failed",
          settings: {
            batch_size: 5,
            max_retries: 0,
            retry_delay: 9,
            max_concurrency: 2,
            max_wait_time_ms: 100,
          },
        },
      },
    ]);
  });

  it("sends no value for a setting that the code leaves out or sets to null", async () => {
    mockFetch((call) => (isList(call) ? ok([]) : ok(storedPull)));

    await consumer.create({
      ...pullParams,
      DeadLetterQueue: null,
      MaxConcurrency: null,
    });

    expect(requests()[1]!.body).toEqual({ type: "http_pull", settings: {} });
  });

  it("doesn't take over a consumer that the queue has already", async () => {
    mockFetch((call) =>
      isList(call)
        ? ok([{ ...storedWorker, consumer_id: "theirs" }])
        : hasConsumer(),
    );

    await expect(consumer.create(workerParams)).rejects.toThrow(
      `The queue ${QueueId} in the Cloudflare account acc already has a consumer`,
    );
    expect(calls.map((call) => call.method)).toEqual(["GET", "POST"]);
  });

  it("creates the consumer while the list still shows a deleted one", async () => {
    mockFetch((call) =>
      ok(
        isList(call)
          ? [{ ...storedWorker, consumer_id: "deleted" }]
          : storedWorker,
      ),
    );

    await expect(consumer.create(workerParams)).resolves.toEqual({
      ConsumerId: "c1",
    });
    expect(calls.map((call) => call.method)).toEqual(["GET", "POST"]);
  });

  it("doesn't take a consumer from before the create for the one that it made", async () => {
    let lists = 0;
    mockFetch((call) => {
      if (!isList(call)) throw new TypeError("lost response");
      const old = { ...storedWorker, consumer_id: "deleted" };
      return ok([++lists < 3 ? old : storedWorker]);
    });

    await expect(consumer.create(workerParams)).resolves.toEqual({
      ConsumerId: "c1",
    });
    expect(calls.map((call) => call.method)).toEqual([
      "GET",
      "POST",
      "GET",
      "GET",
    ]);
  });

  it("throws a plain error when a consumer is added between the check and the create", async () => {
    mockFetch((call) => (isList(call) ? ok([]) : hasConsumer()));

    const error = await consumer.create(workerParams).catch((e) => e);
    expect(error.message).toMatch(/already has a consumer/);
    expect(error.constructor).toBe(Error);
  });

  it.each(["GET", "POST"])(
    "tries again when the %s answers that a new queue doesn't exist",
    async (method) => {
      mockFetch((call) => (call.method === method ? missingQueue() : ok([])));

      const error = await consumer.create(workerParams).catch((e) => e);
      expect(error).toBeInstanceOf(ResourceOperationPendingError);
      expect(error.retryAfterMs).toBe(2_000);
    },
  );

  it("fails with Cloudflare's message when the Worker has no queue handler", async () => {
    const message =
      "Queue handler is missing. Please see our docs for more information about creating handlers: https://developers.cloudflare.com/queues/configuration/javascript-apis/#consumer.";
    mockFetch((call) => (isList(call) ? ok([]) : fail(400, 11001, message)));

    await expect(consumer.create(workerParams)).rejects.toThrow(message);
  });

  it("returns the consumer that a create with an unknown outcome made", async () => {
    let created = false;
    mockFetch((call) => {
      if (isList(call)) return ok(created ? [storedWorker] : []);
      created = true;
      throw new TypeError("lost response");
    });

    await expect(consumer.create(workerParams)).resolves.toEqual({
      ConsumerId: "c1",
    });
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it.each([
    { name: "a pull consumer", others: [storedPull] },
    { name: "another Worker", others: [{ ...storedWorker, script: "other" }] },
    { name: "several consumers", others: [storedWorker, storedPull] },
  ])("does not claim $name after losing the reply", async ({ others }) => {
    let posted = false;
    mockFetch((call) => {
      if (isList(call)) return ok(posted ? others : []);
      posted = true;
      throw new TypeError("lost response");
    });
    await expect(consumer.create(workerParams)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("reports the create as unknown when no lookup after it finds a consumer", async () => {
    mockFetch((call) => (isList(call) ? ok([]) : fail(502, 0, "bad gateway")));

    await expect(consumer.create(workerParams)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });
});

describe("read", () => {
  it("returns the params of a Worker consumer, with null for what isn't set", async () => {
    mockFetch(() => ok(storedWorker));

    await expect(consumer.read!(key)).resolves.toEqual({
      ...key,
      Type: "worker",
      ScriptName: workerParams.ScriptName,
      DeadLetterQueue: null,
      BatchSize: 10,
      MaxRetries: 3,
      RetryDelay: 0,
      MaxConcurrency: null,
      MaxWaitTimeMs: 5000,
    });
    expect(calls[0]!.url).toBe(`${API}/c1`);
  });

  it("returns only the params that an HTTP pull consumer has", async () => {
    mockFetch(() => ok({ ...storedPull, dead_letter_queue: "failed" }));

    await expect(consumer.read!(key)).resolves.toEqual({
      ...key,
      Type: "http_pull",
      DeadLetterQueue: "failed",
      BatchSize: 10,
      MaxRetries: 3,
      RetryDelay: 0,
      VisibilityTimeoutMs: 30_000,
    });
  });

  it.each([
    [
      "consumer",
      () =>
        fail(
          404,
          11006,
          "Queue consumer 'c1' not found. Please make sure it exists and try again.",
        ),
    ],
    ["queue", missingQueue],
  ])("reports a missing %s as not found", async (_name, answer) => {
    mockFetch(answer);

    await expect(consumer.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("doesn't report another 404 as not found", async () => {
    mockFetch(() => fail(404, 7003, "Could not route to /accounts/acc"));

    const error = await consumer.read!(key).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceNotFoundError);
    expect(error.message).toBe("Could not route to /accounts/acc");
  });
});

describe("update", () => {
  // The PUT resets what the request leaves out.
  it("sends the whole config, without what the code leaves out", async () => {
    mockFetch(() => ok(storedWorker));

    await consumer.update!(key, {} as any, { ...workerParams, BatchSize: 5 }, {
      ...key,
      ...workerParams,
    } as any);

    expect(requests()).toEqual([
      {
        request: `PUT ${API}/c1`,
        body: {
          type: "worker",
          script_name: workerParams.ScriptName,
          settings: { batch_size: 5 },
        },
      },
    ]);
  });
});

describe("delete", () => {
  it("deletes the consumer", async () => {
    mockFetch(() => ok());

    await consumer.delete(key, {} as any);

    expect(requests()).toEqual([{ request: `DELETE ${API}/c1` }]);
  });

  it.each([
    [
      "consumer",
      () =>
        fail(
          404,
          11006,
          `Queue consumer 'c1' not found. Please make sure it exists and try again.: consumer c1 does not exist for queue ${QueueId}`,
        ),
    ],
    ["queue", missingQueue],
  ])("succeeds when the %s is already gone", async (_name, answer) => {
    mockFetch(answer);

    await expect(consumer.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("fails for any other error", async () => {
    mockFetch(() => fail(403, 10000, "Authentication error"));

    await expect(consumer.delete(key, {} as any)).rejects.toThrow(
      "Authentication error",
    );
  });
});

describe("the config", () => {
  const { ScriptName } = workerParams;
  const paramsOf = (config: object) =>
    new QueueConsumer("consumer:config", {
      config: { QueueId, ...config } as any,
    }).getParams();

  it("derives the account", async () => {
    await expect(
      paramsOf({ Type: "worker", ScriptName, MaxConcurrency: 2 }),
    ).resolves.toMatchObject({ AccountId: "acc", MaxConcurrency: 2 });
    await expect(
      paramsOf({ Type: "http_pull", VisibilityTimeoutMs: 0 }),
    ).resolves.toMatchObject({ AccountId: "acc", VisibilityTimeoutMs: 0 });
  });

  it("refuses a Worker consumer without a Worker", async () => {
    await expect(paramsOf({ Type: "worker" })).rejects.toThrow(
      "A queue consumer of the type worker needs ScriptName",
    );
  });

  it.each([
    ["http_pull", "ScriptName", ScriptName],
    ["http_pull", "MaxConcurrency", 2],
    ["http_pull", "MaxWaitTimeMs", 0],
    ["worker", "VisibilityTimeoutMs", 0],
  ])(
    "refuses a consumer of the type %s with %s",
    async (Type, param, value) => {
      await expect(paramsOf({ Type, [param]: value })).rejects.toThrow(
        `A queue consumer of the type ${Type} can't have ${param}`,
      );
    },
  );

  const isValid = (param: keyof typeof consumer.schema, value: unknown) => {
    const result = consumer.schema[param].value["~standard"].validate(value);
    return !(result as { issues?: unknown }).issues;
  };

  it.each([
    ["BatchSize", 1, 100],
    ["MaxRetries", 0, 100],
    ["RetryDelay", 0, 86_400],
    ["MaxConcurrency", 1, 250],
    ["MaxWaitTimeMs", 0, 60_000],
    ["VisibilityTimeoutMs", 0, 43_200_000],
  ] as const)("accepts a %s from %i to %i", (param, min, max) => {
    expect(isValid(param, min)).toBe(true);
    expect(isValid(param, max)).toBe(true);
    expect(isValid(param, min - 1)).toBe(false);
    expect(isValid(param, max + 1)).toBe(false);
    expect(isValid(param, min + 0.5)).toBe(false);
  });

  it("refuses a queue's name as QueueId, and a name that no queue can have", () => {
    expect(isValid("QueueId", QueueId)).toBe(true);
    expect(isValid("QueueId", "shop--dev--jobs")).toBe(false);
    expect(isValid("DeadLetterQueue", "shop--dev--failed")).toBe(true);
    expect(isValid("DeadLetterQueue", "")).toBe(false);
  });
});
