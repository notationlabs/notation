import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlan } from "@notation/reconciler";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { Queue } from "src/resources/queues";
import { calls, fail, mockFetch, ok, type Call } from "../mock-api";

const API = "https://api.cloudflare.com/client/v4/accounts/acc/queues";

const params = { AccountId: "acc", QueueName: "app--dev--jobs" };
const key = { AccountId: "acc", QueueId: "q1" };
const stored = {
  queue_id: "q1",
  queue_name: params.QueueName,
  settings: { delivery_delay: 0, message_retention_period: 345_600 },
};

const queue = new Queue("queue:jobs", {
  config: { QueueName: params.QueueName },
});

const isList = (call: Call) =>
  call.method === "GET" && call.url.startsWith(`${API}?`);

const requests = () =>
  calls.map(({ method, url, body }) => ({
    request: `${method} ${url}`,
    ...(body ? { body: JSON.parse(body as string) } : {}),
  }));

const nameTaken = () =>
  fail(
    409,
    11009,
    "Queue name 'app--dev--jobs' is already taken. Please use a different name and try again.",
  );

const notFound = () =>
  fail(
    404,
    11000,
    "Queue 'q1' not found. Please verify it exists and try again.",
  );

const update = (desired: object) =>
  queue.update!(key, {} as any, { ...params, ...desired }, {
    ...key,
    ...params,
  } as any);

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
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
  it("checks the name is free, then creates the queue with its settings", async () => {
    mockFetch((call) => (isList(call) ? ok([]) : ok(stored)));

    await expect(
      queue.create({
        ...params,
        Jurisdiction: "eu",
        DeliveryDelay: 5,
        DeliveryPaused: true,
        MessageRetentionPeriod: 60,
      }),
    ).resolves.toEqual({ QueueId: "q1" });

    expect(requests()).toEqual([
      { request: `GET ${API}?name=app--dev--jobs` },
      {
        request: `POST ${API}`,
        body: {
          queue_name: params.QueueName,
          jurisdiction: "eu",
          settings: {
            delivery_delay: 5,
            delivery_paused: true,
            message_retention_period: 60,
          },
        },
      },
    ]);
  });

  it("sends no value for a setting that the code leaves out", async () => {
    mockFetch((call) => (isList(call) ? ok([]) : ok(stored)));

    await queue.create(params);

    expect(requests()[1]!.body).toEqual({
      queue_name: params.QueueName,
      settings: {},
    });
  });

  it("doesn't take over a queue that has the name already", async () => {
    mockFetch(() => ok([{ ...stored, queue_id: "theirs" }]));

    await expect(queue.create(params)).rejects.toThrow(
      "The Cloudflare account acc already has a queue named app--dev--jobs. Give this queue another name",
    );
    expect(calls).toHaveLength(1);
  });

  it("throws a plain error when the name is taken between the check and the create", async () => {
    mockFetch((call) => (isList(call) ? ok([]) : nameTaken()));

    const error = await queue.create(params).catch((e) => e);
    expect(error.message).toMatch(/already has a queue named app--dev--jobs/);
    expect(error.constructor).toBe(Error);
  });

  it("fails, and doesn't report the create as unknown, when the check fails", async () => {
    mockFetch(() => fail(502, 0, "bad gateway"));

    const error = await queue.create(params).catch((e) => e);
    expect(error.message).toBe("bad gateway");
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(calls).toHaveLength(1);
  });

  it("returns the queue that a create with an unknown outcome made, also when the first lookups miss it", async () => {
    const lookups = [
      () => fail(502, 0, "bad gateway"),
      () => ok([]),
      () => ok([stored]),
    ];
    let created = false;
    mockFetch((call) => {
      if (call.method === "POST") {
        created = true;
        throw new TypeError("lost response");
      }
      return created ? lookups.shift()!() : ok([]);
    });

    await expect(queue.create(params)).resolves.toEqual({ QueueId: "q1" });
    expect(lookups).toHaveLength(0);
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("reports the create as unknown when no lookup after it finds the queue", async () => {
    mockFetch((call) => (isList(call) ? ok([]) : fail(502, 0, "bad gateway")));

    await expect(queue.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });
});

describe("read", () => {
  it("returns the settings, and leaves out the jurisdiction", async () => {
    mockFetch(() =>
      ok({
        ...stored,
        jurisdiction: "eu",
        settings: { ...stored.settings, delivery_paused: true },
      }),
    );

    await expect(queue.read!(key)).resolves.toEqual({
      ...key,
      QueueName: params.QueueName,
      DeliveryDelay: 0,
      DeliveryPaused: true,
      MessageRetentionPeriod: 345_600,
    });
    expect(calls[0]!.url).toBe(`${API}/q1`);
  });

  it("returns that delivery isn't paused when Cloudflare leaves the setting out", async () => {
    mockFetch(() => ok(stored));

    await expect(queue.read!(key)).resolves.toMatchObject({
      DeliveryPaused: false,
    });
  });

  it("reports a missing queue as not found", async () => {
    mockFetch(notFound);

    await expect(queue.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("doesn't report another 404 as not found", async () => {
    mockFetch(() => fail(404, 7003, "Could not route to /accounts/acc"));

    const error = await queue.read!(key).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceNotFoundError);
    expect(error.message).toBe("Could not route to /accounts/acc");
  });
});

describe("update", () => {
  // The PUT sets what the request leaves out to Cloudflare's default.
  it("sends the whole config, and the retention period that the code leaves out", async () => {
    mockFetch(() => ok(stored));

    await update({ QueueName: "renamed", DeliveryDelay: 5 });

    expect(requests()).toEqual([
      { request: `GET ${API}/q1` },
      {
        request: `PUT ${API}/q1`,
        body: {
          queue_name: "renamed",
          settings: { delivery_delay: 5, message_retention_period: 345_600 },
        },
      },
    ]);
  });

  it("explains the error when a rename takes another queue's name", async () => {
    mockFetch(({ method }) => (method === "PUT" ? nameTaken() : ok(stored)));

    await expect(update({ QueueName: "taken" })).rejects.toThrow(
      "already has a queue named taken",
    );
  });

  it("fails for a queue that doesn't exist", async () => {
    mockFetch(notFound);

    await expect(update({})).rejects.toThrow("Queue 'q1' not found");
  });
});

describe("delete", () => {
  it("deletes the queue", async () => {
    mockFetch(() => ok());

    await queue.delete(key, {} as any);

    expect(requests()).toEqual([{ request: `DELETE ${API}/q1` }]);
  });

  it("succeeds when the queue is already gone", async () => {
    mockFetch(notFound);

    await expect(queue.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("fails with Cloudflare's message while something uses the queue", async () => {
    const message =
      "Cannot delete queue 'app--dev--jobs' that serves as dead letter queue for consumers. Unbind queue 'app--dev--jobs' from the consumers 'c1'; then try again.";
    mockFetch(() => fail(400, 11005, message));

    await expect(queue.delete(key, {} as any)).rejects.toThrow(message);
  });
});

describe("the schema", () => {
  const isValid = (
    field: Exclude<keyof typeof queue.schema, "AccountId" | "QueueId">,
    value: unknown,
  ) => {
    const result = queue.schema[field].value["~standard"].validate(value);
    return !(result as { issues?: unknown }).issues;
  };

  it.each(["a", "7", "app--dev--jobs", "0-a", "a".repeat(63)])(
    "accepts the name %s",
    (name) => expect(isValid("QueueName", name)).toBe(true),
  );

  it.each(["", "Jobs", "a_b", "a.b", "-a", "a-", "é", "a\n", "a".repeat(64)])(
    "refuses the name %j",
    (name) => expect(isValid("QueueName", name)).toBe(false),
  );

  it.each([
    ["DeliveryDelay", 0, 86_400],
    ["MessageRetentionPeriod", 60, 1_209_600],
  ] as const)("accepts a %s from %i to %i", (field, min, max) => {
    expect(isValid(field, min)).toBe(true);
    expect(isValid(field, max)).toBe(true);
    expect(isValid(field, min - 1)).toBe(false);
    expect(isValid(field, max + 1)).toBe(false);
    expect(isValid(field, min + 0.5)).toBe(false);
  });

  it("refuses a change of jurisdiction or account", () => {
    const { Jurisdiction, AccountId } = queue.schema;
    if (Jurisdiction.propertyType !== "param") throw new Error("not a param");
    if (AccountId.propertyType !== "param") throw new Error("not a param");

    expect(Jurisdiction.rejectReplace?.(undefined, "eu")).toMatch(
      /The jurisdiction of this queue is not set, and the code sets it to eu/,
    );
    expect(Jurisdiction.rejectReplace?.("eu", undefined)).toMatch(
      /The jurisdiction of this queue is eu, and the code sets it to nothing/,
    );
    expect(AccountId.rejectReplace?.("acc", "other")).toMatch(
      /CLOUDFLARE_ACCOUNT_ID is other, but this queue was created in the account acc/,
    );
  });
});

describe("a requested replace", () => {
  const plan = (overrideLossProtection?: string[]) => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
    const record = {
      version: 1,
      id: queue.id,
      type: queue.type,
      provider: "@notation/cloudflare/resources",
      config: {},
      params,
      output: { ...params, ...key },
      dependsOn: [],
      lastOperation: "create",
      lastOperationAt: "2026-12-27T00:00:00.000Z",
    } as any;
    return createPlan({
      app: "app",
      stage: "test",
      resources: [queue],
      state: {
        get: async (id: string) => (id === queue.id ? record : undefined),
        values: async () => [record],
      },
      driftDetection: false,
      deploymentId: "app:test",
      overrides: { replace: [{ id: queue.id }], overrideLossProtection },
    });
  };

  it("fails, and names the flag that allows it", async () => {
    await expect(plan()).rejects.toThrow(
      "cloudflare:queue:queue:jobs: Replacing this queue would delete it and its messages. To replace it, pass --override-loss-protection cloudflare:queue:queue:jobs with --replace.",
    );
  });

  it("is planned with --override-loss-protection", async () => {
    expect((await plan([queue.id])).nodes[0]).toMatchObject({
      id: queue.id,
      decision: "replace",
    });
  });
});
