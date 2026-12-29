import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlan, type Overrides } from "@notation/reconciler";
import {
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { PipelinesStream } from "src/resources/pipelines";
import { calls, fail, mockFetch, ok } from "../mock-api";

const STREAMS_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/pipelines/v1/streams";
const ID = "0123456789abcdef0123456789abcdef";
const STREAM_URL = `${STREAMS_URL}/${ID}`;
const Endpoint = `https://${ID}.ingest.cloudflare.com`;

const key = { AccountId: "acc", StreamId: ID };
const params = { AccountId: "acc", StreamName: "shop_orders" };

type Config = ConstructorParameters<typeof PipelinesStream>[1]["config"];

const declare = (changes: object = {}) =>
  new PipelinesStream("stream:orders", {
    config: { StreamName: params.StreamName, ...changes } as Config,
  });
const stream = declare();

/** What Cloudflare returns for a stream that was created with only a name. */
const stored = {
  id: ID,
  name: params.StreamName,
  version: 1,
  created_at: "2026-12-29T10:00:00.000Z",
  modified_at: "2026-12-29T10:00:00.000Z",
  endpoint: Endpoint,
  jurisdiction: "default",
  format: { type: "json" },
  schema: { fields: [{ name: "value", type: "json", required: true }] },
  http: { enabled: true, authentication: false, cors: {} },
  worker_binding: { enabled: true },
};

const serverError = () => fail(500, 500, "Internal Server Error");
const missing = () => fail(404, 1016, "Stream does not exist");

/** Answers the search for the name with `streams`, and the create with `created`. */
const mockCreate = (created: () => Response, streams: () => object[]) =>
  mockFetch(({ method }) => (method === "GET" ? ok(streams()) : created()));

const bodyOf = (index: number) => JSON.parse(calls[index]!.body as string);
const requests = () => calls.map(({ method, url }) => [method, url]);

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("create", () => {
  const search = `${STREAMS_URL}?name=shop_orders&page=1&per_page=100`;

  it("checks that the name is free, then creates the stream", async () => {
    // The search also returns longer names.
    mockCreate(
      () => ok(stored),
      () => [{ ...stored, id: "other", name: "shop_orders_2" }],
    );

    expect(await stream.create(params)).toEqual({ StreamId: ID });
    expect(requests()).toEqual([
      ["GET", search],
      ["POST", STREAMS_URL],
    ]);
    expect(bodyOf(1)).toEqual({
      name: "shop_orders",
      http: { enabled: true, authentication: false },
      worker_binding: { enabled: true },
    });
  });

  it("sends each setting", async () => {
    mockCreate(
      () => ok(stored),
      () => [],
    );
    const Schema = {
      fields: [{ name: "id", type: "string" as const, required: true }],
    };

    await stream.create({
      ...params,
      Jurisdiction: "default",
      Schema,
      HttpAuthentication: true,
      CorsOrigins: ["https://example.com"],
      WorkerBindingEnabled: false,
    });

    expect(bodyOf(1)).toEqual({
      name: "shop_orders",
      jurisdiction: "default",
      schema: Schema,
      http: {
        enabled: true,
        authentication: true,
        cors: { origins: ["https://example.com"] },
      },
      worker_binding: { enabled: false },
    });
  });

  it("fails when a stream has the name in another case, also on a later page", async () => {
    const page = Array.from({ length: 100 }, (_, i) => ({
      ...stored,
      name: `shop_orders_${i}`,
    }));
    mockFetch(({ url }) =>
      ok(url.includes("page=1&") ? page : [{ ...stored, name: "Shop_Orders" }]),
    );

    await expect(stream.create(params)).rejects.toThrow(
      "The Cloudflare account acc already has a stream named shop_orders, or one whose name differs only by case.",
    );
    expect(calls.map(({ method }) => method)).toEqual(["GET", "GET"]);
  });

  it("doesn't take over a stream that is created after the check", async () => {
    mockCreate(
      () => fail(422, 1003, "Stream with this name already exists"),
      () => [],
    );

    const error = await stream.create(params).catch((error) => error);
    expect(error.message).toContain("already has a stream named shop_orders");
    expect(error.name).toBe("Error");
  });

  it("finds the stream that a create with a lost answer made", async () => {
    let created = false;
    mockCreate(
      () => {
        created = true;
        throw new TypeError("lost response");
      },
      () => (created ? [stored] : []),
    );

    expect(await stream.create(params)).toEqual({ StreamId: ID });
  });

  it("names a sink with the same name as the possible cause of a server error", async () => {
    vi.useFakeTimers();
    mockCreate(serverError, () => []);

    const failed = stream.create(params).catch((error) => error);
    await vi.runAllTimersAsync();

    const error = await failed;
    expect(ResourceCreationUnknownError.is(error)).toBe(true);
    expect(error.message).toContain(
      "Internal Server Error. Cloudflare gives this answer to every create of a stream whose name a sink has.",
    );
  });

  it("knows that a refused create made nothing", async () => {
    mockCreate(
      () => fail(403, 100, "Forbidden"),
      () => [],
    );

    const error = await stream.create(params).catch((error) => error);
    expect(error.message).toContain("Forbidden");
    expect(ResourceCreationUnknownError.is(error)).toBe(false);
  });
});

describe("read", () => {
  it("returns the endpoint and the settings, and leaves out what can't change", async () => {
    mockFetch(() => ok(stored));

    expect(await stream.read(key)).toEqual({
      ...key,
      Endpoint,
      HttpEnabled: true,
      HttpAuthentication: false,
      CorsOrigins: [],
      WorkerBindingEnabled: true,
    });
    expect(requests()).toEqual([["GET", STREAM_URL]]);
  });

  it("returns no endpoint when HTTP is disabled", async () => {
    const { endpoint: _, ...rest } = stored;
    const http = { enabled: false, authentication: false, cors: {} };
    mockFetch(() => ok({ ...rest, http }));

    expect(await stream.read(key)).toMatchObject({
      Endpoint: undefined,
      HttpEnabled: false,
    });
  });

  it("reports a stream that doesn't exist", async () => {
    mockFetch(missing);

    await expect(stream.read(key)).rejects.toSatisfy(ResourceNotFoundError.is);
  });

  it("doesn't report a stream as missing when the token can't read it", async () => {
    mockFetch(() => fail(403, 10000, "Authentication error"));

    const error = await stream.read(key).catch((error) => error);
    expect(error.message).toContain("Authentication error");
    expect(ResourceNotFoundError.is(error)).toBe(false);
  });
});

describe("update", () => {
  const update = (changes: object) =>
    stream.update!(
      key,
      changes as typeof params,
      { ...params, ...changes },
      {} as never,
    );

  it("sends all the settings in one request, with the defaults of those that aren't set", async () => {
    mockFetch(() => ok(stored));

    await update({ WorkerBindingEnabled: false });

    expect(requests()).toEqual([["PATCH", STREAM_URL]]);
    // Without `cors`, Cloudflare removes the origins.
    expect(bodyOf(0)).toEqual({
      http: { enabled: true, authentication: false },
      worker_binding: { enabled: false },
    });
  });

  it("tries again after the server error of an overlapping change", async () => {
    mockFetch(serverError);

    await expect(update({ HttpEnabled: false })).rejects.toSatisfy(
      ResourceOperationPendingError.is,
    );
  });
});

describe("delete", () => {
  it("deletes the stream", async () => {
    mockFetch(() => ok({}));

    await stream.delete!(key, {} as never);
    expect(requests()).toEqual([["DELETE", STREAM_URL]]);
  });

  it("says what to do when a pipeline uses the stream", async () => {
    mockFetch(() =>
      fail(422, 1010, "Stream still in use and cannot be deleted"),
    );

    const error = await stream.delete!(key, {} as never).catch(
      (error) => error,
    );
    expect(ResourceDeletionRefusedError.is(error)).toBe(true);
    expect(error.message).toContain(
      `Stream still in use and cannot be deleted. A pipeline reads from the stream ${ID}. Delete the pipeline`,
    );
  });
});

describe("the config", () => {
  it.each(["a", "_", "9Shop_orders", "a".repeat(128)])(
    "accepts the name %s",
    (StreamName) => expect(() => declare({ StreamName })).not.toThrow(),
  );

  it.each([
    "",
    "a".repeat(129),
    "shop-orders",
    "shop orders",
    "a.b",
    "é",
    "a\n",
  ])("rejects the name %j", (StreamName) =>
    expect(() => declare({ StreamName })).toThrow(
      "A stream name must be 1 to 128 letters, digits and underscores.",
    ),
  );

  it.each([
    [["*"]],
    [["http://localhost:3000", "https://*.example.com", "HTTPS://a.example"]],
    [[1, 2, 3, 4, 5].map((i) => `https://a${i}.example.com`)],
  ])("accepts the origins %j", (CorsOrigins) =>
    expect(() => declare({ CorsOrigins })).not.toThrow(),
  );

  it.each([
    [["example.com"]],
    [["https://example.com/"]],
    [["https://example.com/path"]],
    [[""]],
    [[1, 2, 3, 4, 5, 6].map((i) => `https://a${i}.example.com`)],
  ])("rejects the origins %j", (CorsOrigins) =>
    expect(() => declare({ CorsOrigins })).toThrow(/CORS origin/),
  );

  it("accepts a schema with nested fields", () => {
    const fields = [
      { name: "id", type: "string", required: true },
      { name: "at", type: "timestamp", unit: "second" },
      {
        name: "customer",
        type: "struct",
        // A struct can use the name of a column.
        fields: [{ name: "id", type: "int64" }],
      },
      {
        name: "items",
        type: "list",
        items: { type: "struct", fields: [{ name: "sku", type: "string" }] },
      },
    ];
    expect(() => declare({ Schema: { fields } })).not.toThrow();
  });

  const text = { name: "a", type: "string" };
  it.each<[string, object[]]>([
    ["no fields", []],
    ["an unknown type", [{ name: "a", type: "uuid" }]],
    ["a field without a name", [{ type: "string" }]],
    ["a field without a type", [{ name: "a" }]],
    ["a struct without fields", [{ name: "a", type: "struct" }]],
    ["a list without items", [{ name: "a", type: "list" }]],
    ["an unknown unit", [{ name: "a", type: "timestamp", unit: "minute" }]],
    ["a unit on another type", [{ ...text, unit: "second" }]],
    ["an unknown property", [{ ...text, requird: true }]],
    ["a property set to undefined", [{ ...text, required: undefined }]],
    ["two fields with one name", [text, { ...text, type: "int32" }]],
    [
      "two fields of a struct with one name",
      [{ name: "s", type: "struct", fields: [text, text] }],
    ],
  ])("rejects a schema with %s", (_case, fields) =>
    expect(() => declare({ Schema: { fields } })).toThrow("Invalid Schema"),
  );

  it("needs HTTP or the Worker binding", async () => {
    await expect(
      declare({ HttpEnabled: false, WorkerBindingEnabled: false }).getParams(),
    ).rejects.toThrow("A stream needs at least one of them");
  });

  it.each([{ HttpAuthentication: true }, { CorsOrigins: ["*"] }])(
    "rejects %j when HTTP is disabled",
    async (setting) => {
      await expect(
        declare({ HttpEnabled: false, ...setting }).getParams(),
      ).rejects.toThrow("need HttpEnabled");
    },
  );

  it("can set the defaults of the HTTP settings when HTTP is disabled", async () => {
    const off = {
      HttpEnabled: false,
      HttpAuthentication: false,
      CorsOrigins: [],
    };
    expect(await declare(off).getParams()).toEqual({ ...params, ...off });
  });
});

describe("a replace", () => {
  const id = "cloudflare:pipelines-stream:stream:orders";

  const plan = async (changes: object, overrides?: Overrides) => {
    const record = {
      version: 1,
      id,
      type: stream.type,
      provider: "@notation/cloudflare/resources",
      config: {},
      params,
      output: { ...params, ...key, Endpoint },
      dependsOn: [],
      lastOperation: "create",
      lastOperationAt: "2026-12-29T00:00:00.000Z",
    } as any;
    const { nodes } = await createPlan({
      app: "app",
      stage: "test",
      resources: [declare(changes)],
      state: {
        get: async (wanted: string) => (wanted === id ? record : undefined),
        values: async () => [record],
      },
      driftDetection: false,
      deploymentId: "app:test",
      overrides,
    });
    return nodes[0];
  };

  const replaced = [
    { StreamName: "shop_payments" },
    { Jurisdiction: "fedramp" },
    { Schema: { fields: [{ name: "id", type: "string" }] } },
  ];

  it.each(replaced)("is refused for the change %j", async (changes) => {
    await expect(plan(changes)).rejects.toThrow(
      "a replace deletes the stream with its buffered events",
    );
  });

  it.each(replaced)(
    "is planned for the change %j with --override-loss-protection, and deletes the old stream first",
    async (changes) => {
      expect(
        await plan(changes, {
          replace: [{ id }],
          overrideLossProtection: [id],
        }),
      ).toMatchObject({ decision: "replace", replaceOrder: "delete-first" });
    },
  );

  it("isn't planned when the config sets the defaults", async () => {
    expect(
      await plan({
        Jurisdiction: "default",
        Schema: { fields: [{ name: "value", type: "json", required: true }] },
        HttpEnabled: true,
        HttpAuthentication: false,
        CorsOrigins: [],
        WorkerBindingEnabled: true,
      }),
    ).toMatchObject({ decision: "noop" });
  });

  it("is always refused for the account", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "other");

    await expect(
      plan({}, { replace: [{ id }], overrideLossProtection: [id] }),
    ).rejects.toThrow("A stream can't move to another account");
  });
});
