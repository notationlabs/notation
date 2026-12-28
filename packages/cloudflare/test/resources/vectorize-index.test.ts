import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlan, type Overrides } from "@notation/reconciler";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { VectorizeIndex } from "src/resources/vectorize";
import { calls, fail, mockFetch, ok } from "../mock-api";

const INDEXES_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/vectorize/v2/indexes";
const INDEX_URL = `${INDEXES_URL}/app--dev--products`;

const params = {
  AccountId: "acc",
  IndexName: "app--dev--products",
  Description: "Product embeddings",
  Config: { dimensions: 768, metric: "cosine" as const },
};

const key = { AccountId: params.AccountId, IndexName: params.IndexName };

const { AccountId: _, ...config } = params;

const index = new VectorizeIndex("index:products", { config });

const missing = () =>
  fail(
    404,
    3000,
    'vectorize.index.not_found - Index name "app--dev--products"',
  );

const deleted = () =>
  fail(410, 3005, 'vectorize.index.deleted - Index name "app--dev--products"');

const found = () =>
  ok({
    name: params.IndexName,
    description: params.Description,
    config: params.Config,
    created_on: "2026-12-01T00:00:00.000000Z",
    modified_on: "2026-12-01T00:00:00.000000Z",
  });

/**
 * Mocks the calls of a create. The check for an existing index gets the
 * response `missing`, and the create call gets the response `created`.
 */
const mockCreate = (created: () => Response) =>
  mockFetch((call) => (call.method === "GET" ? missing() : created()));

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("VectorizeIndex", () => {
  it("checks that the name is free, then creates the index", async () => {
    mockCreate(found);

    await index.create(params);

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["GET", INDEX_URL],
      ["POST", INDEXES_URL],
    ]);
    expect(JSON.parse(calls[1]!.body as string)).toEqual({
      name: "app--dev--products",
      description: "Product embeddings",
      config: { dimensions: 768, metric: "cosine" },
    });
  });

  it("creates an index from a preset, with the name of a deleted index", async () => {
    mockFetch((call) => (call.method === "GET" ? deleted() : found()));

    await index.create({
      ...key,
      Config: { preset: "@cf/baai/bge-base-en-v1.5" },
    });

    expect(JSON.parse(calls[1]!.body as string)).toEqual({
      name: "app--dev--products",
      config: { preset: "@cf/baai/bge-base-en-v1.5" },
    });
  });

  it("doesn't take over an index that exists already", async () => {
    mockFetch(found);

    await expect(index.create(params)).rejects.toThrow(
      "A Vectorize index named app--dev--products already exists in the Cloudflare account acc. Give this index another name",
    );
    expect(calls).toHaveLength(1);
  });

  it("doesn't take over an index that is created after the check", async () => {
    mockCreate(() =>
      fail(
        409,
        3002,
        'vectorize.index.duplicate_name - Index name "app--dev--products"',
      ),
    );

    await expect(index.create(params)).rejects.toThrow(
      "A Vectorize index named app--dev--products already exists in the Cloudflare account acc.",
    );
  });

  it("reports a create whose response was a server error as unknown", async () => {
    mockCreate(() => fail(500, 10001, "internal"));

    await expect(index.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("doesn't report the create as unknown when the check for an existing index fails", async () => {
    mockFetch(() => fail(502, 10001, "bad gateway"));

    const error = await index.create(params).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(error).toMatchObject({ status: 502, message: "bad gateway" });
    expect(calls).toHaveLength(1);
  });

  it("fails with Cloudflare's message for dimensions that Cloudflare refuses", async () => {
    const message =
      "vectorize.index.invalid_config - For an optimal trained index, vector dimensions 1532 is not supported";
    mockCreate(() => fail(400, 3003, message));

    await expect(
      index.create({
        ...params,
        Config: { dimensions: 1532, metric: "cosine" },
      }),
    ).rejects.toMatchObject({ message, code: "3003" });
  });

  it("tries a rate-limited create again", async () => {
    mockCreate(() => fail(400, 971, "Please wait"));

    await expect(index.create(params)).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
  });

  it("reads only the key, so that a different config never plans a replace", async () => {
    mockFetch(found);

    await expect(index.read!(key)).resolves.toEqual(key);
  });

  it.each([
    ["missing", missing],
    ["deleted", deleted],
  ])(
    "reads a %s index as not found, and deletes it without an error",
    async (_name, response) => {
      mockFetch(response);

      await expect(index.read!(key)).rejects.toBeInstanceOf(
        ResourceNotFoundError,
      );
      await expect(index.delete(key, {} as any)).resolves.toBeUndefined();
    },
  );

  it("doesn't take a permission error for a missing index", async () => {
    mockFetch(() => fail(403, 10000, "Authentication error"));

    for (const call of [index.read!(key), index.delete(key, {} as any)]) {
      await expect(call).rejects.toMatchObject({
        status: 403,
        message: "Authentication error",
      });
    }
  });

  it("deletes the index", async () => {
    mockFetch(() => ok());

    await index.delete(key, {} as any);

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["DELETE", INDEX_URL],
    ]);
  });

  it("takes the account from CLOUDFLARE_ACCOUNT_ID", async () => {
    await expect(index.getParams()).resolves.toEqual(params);
  });
});

describe("the config of a VectorizeIndex", () => {
  const declare = (changes: object) =>
    new VectorizeIndex("index:declared", {
      config: { ...config, ...changes },
    });

  it.each(["ab", "a_b-1", "a".repeat(64)])("accepts the name %s", (name) => {
    expect(() => declare({ IndexName: name })).not.toThrow();
  });

  it.each(["a", "Products", "a.b", "1ab", "-ab", "ab-", "ab_", "a".repeat(65)])(
    "rejects the name %s",
    (name) => {
      expect(() => declare({ IndexName: name })).toThrow(
        "A Vectorize index name must be 2 to 64 lowercase letters",
      );
    },
  );

  it.each([31, 1537, 32.5])("rejects %d dimensions", (dimensions) => {
    expect(() => declare({ Config: { dimensions, metric: "cosine" } })).toThrow(
      /Invalid Config .*dimensions: /,
    );
  });

  it.each([
    {},
    { dimensions: 768 },
    { metric: "cosine" },
    { dimensions: 768, metric: "l1" },
    { preset: "unknown" },
    // Cloudflare would ignore the dimensions and the metric.
    {
      preset: "@cf/baai/bge-base-en-v1.5",
      dimensions: 32,
      metric: "euclidean",
    },
  ])("rejects the config %j", (Config) => {
    expect(() => declare({ Config })).toThrow(
      "Expected either dimensions and a metric (cosine, euclidean, dot-product), or only a preset (@cf/baai/bge-small-en-v1.5,",
    );
  });
});

describe("a change to a VectorizeIndex", () => {
  const plan = async (
    changes: object,
    overrides?: Overrides,
    recorded: object = params,
  ) => {
    const resource = new VectorizeIndex("index:products", {
      config: { ...config, ...changes },
    });
    const { nodes } = await createPlan({
      app: "app",
      stage: "test",
      resources: [resource],
      state: stateWith(recorded),
      driftDetection: false,
      deploymentId: "app:test",
      overrides,
    });
    return nodes[0];
  };

  it.each([
    { IndexName: "app--dev--renamed" },
    { Description: "Changed" },
    { Config: { dimensions: 1536, metric: "cosine" } },
  ])("is refused, as it would delete the vectors: %j", async (changes) => {
    await expect(plan(changes)).rejects.toThrow(
      "cloudflare:vectorize-index:index:products: Cloudflare can't change a Vectorize index, so a replace deletes it with its vectors",
    );
  });

  it("is refused with only --replace, also when no param changes", async () => {
    await expect(
      plan(
        {},
        { replace: [{ id: "cloudflare:vectorize-index:index:products" }] },
      ),
    ).rejects.toThrow(
      "declare another one with a new ID and name. To replace it, pass --override-loss-protection cloudflare:vectorize-index:index:products with --replace.",
    );
  });

  it("replaces the index with --override-loss-protection, and deletes the old index first", async () => {
    await expect(
      plan(
        { Config: { dimensions: 1536, metric: "cosine" } },
        {
          replace: [{ id: "cloudflare:vectorize-index:index:products" }],
          overrideLossProtection: ["cloudflare:vectorize-index:index:products"],
        },
      ),
    ).resolves.toMatchObject({
      decision: "replace",
      replaceOrder: "delete-first",
      replaceFields: [
        { name: "Config", known: true },
        { requested: true, known: true },
      ],
    });
  });

  it("is refused for the account, even with --override-loss-protection", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "other");

    await expect(
      plan(
        {},
        {
          replace: [{ id: "cloudflare:vectorize-index:index:products" }],
          overrideLossProtection: ["cloudflare:vectorize-index:index:products"],
        },
      ),
    ).rejects.toThrow(
      "CLOUDFLARE_ACCOUNT_ID is other, but this Vectorize index was created in the account acc.",
    );
  });

  it("isn't needed when an unset description is set to an empty one", async () => {
    const { Description: _, ...unset } = params;

    await expect(
      plan({ Description: "" }, undefined, unset),
    ).resolves.toMatchObject({ decision: "noop" });
  });
});

/** Returns a state in which `cloudflare:vectorize-index:index:products` has the params `recorded`. */
function stateWith(recorded: object) {
  const record = {
    version: 1,
    id: "cloudflare:vectorize-index:index:products",
    type: "cloudflare/vectorize/VectorizeIndex",
    provider: "@notation/cloudflare/resources",
    config: {},
    params: recorded,
    output: recorded,
    dependsOn: [],
    lastOperation: "create" as const,
    lastOperationAt: "2026-12-01T00:00:00.000Z",
  } as any;
  return {
    get: async (id: string) => (id === record.id ? record : undefined),
    values: async () => [record],
  };
}
