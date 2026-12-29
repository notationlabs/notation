import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlan, type Overrides } from "@notation/reconciler";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import {
  VectorizeIndex,
  VectorizeMetadataIndex,
} from "src/resources/vectorize";
import { calls, fail, mockFetch, ok } from "../mock-api";

const URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/vectorize/v2/indexes/products/metadata_index";

const key = {
  AccountId: "acc",
  IndexName: "products",
  PropertyName: "category",
};
const params = { ...key, IndexType: "string" as const };

const declare = (changes: object = {}, indexChanges: object = {}) => {
  const index = new VectorizeIndex("index:products", {
    config: {
      IndexName: "products",
      Config: { dimensions: 768, metric: "cosine" },
      ...indexChanges,
    },
  });
  const metadataIndex = new VectorizeMetadataIndex("metadata:category", {
    config: { PropertyName: "category", IndexType: "string", ...changes },
    dependencies: { index },
  });
  return { index, metadataIndex };
};

const { metadataIndex } = declare();

type Stored = [propertyName: string, indexType: string];

const list = (...stored: Stored[]) =>
  ok({
    metadataIndexes: stored.map(([propertyName, indexType]) => ({
      propertyName,
      indexType,
    })),
  });

const accepted = () =>
  ok({ mutationId: "43b4f83f-97be-4ec3-b25b-c92cbc8293f7" });

/** The metadata indexes of `count` other properties. */
const others = (count: number) =>
  Array.from({ length: count }, (_, i): Stored => [`p${i}`, "String"]);

const indexMissing = () =>
  fail(404, 3000, 'vectorize.index.not_found - Index name "products"');

const indexDeleted = () =>
  fail(410, 3005, 'vectorize.index.deleted - Index name "products"');

const exists = () =>
  fail(400, 40004, "metadata index already exists for this name");

const full = () => fail(400, 40003, "max number of metadata indexes reached");

/** Answers the list call with `listed`, and a create or delete with `sent`. */
const mock = (listed: () => Response, sent: () => Response = accepted) =>
  mockFetch((call) => (call.method === "GET" ? listed() : sent()));

const failure = (promise: Promise<unknown>): Promise<any> =>
  promise.then(
    () => expect.fail("the operation didn't fail"),
    (error) => error,
  );

const sent = () => calls.map((call) => `${call.method} ${call.url}`);

const queued = { Queued: true, Seen: false };
const seen = { Queued: true, Seen: true };

const listErrors: [name: string, response: () => Response][] = [
  ["a rate limit", () => fail(400, 971, "Please wait")],
  ["a server error", () => fail(502, 10001, "bad gateway")],
];

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("create", () => {
  it("checks that the property has no metadata index, sends the create, and waits", async () => {
    mock(() => list(["price", "Number"]));

    const error = await failure(metadataIndex.create(params));

    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect(error.callbackContext).toEqual(queued);
    expect(sent()).toEqual([`GET ${URL}/list`, `POST ${URL}/create`]);
    expect(JSON.parse(calls[1]!.body as string)).toEqual({
      propertyName: "category",
      indexType: "string",
    });
  });

  it("only reads the list while the create is queued", async () => {
    mock(() => list());

    const error = await failure(metadataIndex.create(params, queued));

    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect(error.callbackContext).toEqual(queued);
    expect(sent()).toEqual([`GET ${URL}/list`]);
  });

  it.each([
    ["string", "String"],
    ["number", "Number"],
    ["boolean", "Bool"],
  ] as const)(
    "finishes when two checks in a row list the type %s as %s",
    async (IndexType, stored) => {
      mock(() => list(["category", stored]));

      const first = await failure(
        metadataIndex.create({ ...params, IndexType }, queued),
      );
      expect(first).toBeInstanceOf(ResourceOperationPendingError);
      expect(first.callbackContext).toEqual(seen);

      await expect(
        metadataIndex.create({ ...params, IndexType }, seen),
      ).resolves.toBeUndefined();
    },
  );

  it("starts over when the list returns the old data again", async () => {
    mock(() => list());

    const error = await failure(metadataIndex.create(params, seen));

    expect(error.callbackContext).toEqual(queued);
  });

  it("doesn't take over a metadata index that exists already", async () => {
    mock(() => list(["category", "String"]));

    const error = await failure(metadataIndex.create(params));

    expect(error.constructor).toBe(Error);
    expect(error.message).toBe(
      'The metadata index on "category" of the Vectorize index products already exists. If a previous deploy failed partway, it may be the one that deploy created. Delete it, wait until Cloudflare no longer lists it, then deploy again.',
    );
    expect(sent()).toEqual([`GET ${URL}/list`]);
  });

  it("waits when Cloudflare has the metadata index and the list lacks it", async () => {
    // As after a create whose response was lost.
    mock(() => list(), exists);

    const error = await failure(metadataIndex.create(params));

    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect(error.callbackContext).toEqual(queued);
  });

  it("fails when Cloudflare applied an earlier create with another type", async () => {
    mock(() => list(["category", "Number"]));

    const error = await failure(metadataIndex.create(params, queued));

    expect(error.constructor).toBe(Error);
    expect(error.message).toContain(
      "The type in config is string, and Cloudflare has the type Number.",
    );
  });

  it("fails when Cloudflare dropped the create, because ten others exist", async () => {
    mock(() => list(...others(10)));

    const error = await failure(metadataIndex.create(params, queued));

    expect(error.constructor).toBe(Error);
    expect(error.message).toContain("can have at most 10 metadata indexes");
  });

  it("waits when Cloudflare has the metadata index as the tenth and the list lacks it", async () => {
    // Cloudflare answers 40003 instead of 40004 when the index is full.
    mock(() => list(...others(9)), full);

    const error = await failure(metadataIndex.create(params));

    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect(error.callbackContext).toEqual(queued);
  });

  it("fails with Cloudflare's message when the index is full before the create", async () => {
    mock(() => list(...others(10)), full);

    await expect(metadataIndex.create(params)).rejects.toMatchObject({
      message: "max number of metadata indexes reached",
      code: "40003",
    });
  });

  it("fails when the Vectorize index is deleted while the create is queued", async () => {
    mock(indexDeleted);

    const error = await failure(metadataIndex.create(params, queued));

    expect(error).not.toBeInstanceOf(ResourceOperationPendingError);
    expect(error.message).toContain("The Vectorize index products was deleted");
  });

  it("reports a create whose response was a server error as unknown", async () => {
    mock(
      () => list(),
      () => fail(500, 10001, "internal"),
    );

    await expect(metadataIndex.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("doesn't report the create as unknown when the check before it fails", async () => {
    mock(() => fail(502, 10001, "bad gateway"));

    const error = await failure(metadataIndex.create(params));

    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(sent()).toEqual([`GET ${URL}/list`]);
  });

  it.each(listErrors)(
    "keeps waiting, and doesn't send the create again, after %s of the list",
    async (_name, response) => {
      mock(response);

      const error = await failure(metadataIndex.create(params, seen));

      expect(error).toBeInstanceOf(ResourceOperationPendingError);
      expect(error.callbackContext).toEqual(queued);
      expect(sent()).toEqual([`GET ${URL}/list`]);
    },
  );

  it("sends the create on the next attempt after a rate limit of the check", async () => {
    mock(() => fail(400, 971, "Please wait"));

    const error = await failure(metadataIndex.create(params));

    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect(error.callbackContext).toBeUndefined();
  });
});

describe("read", () => {
  it("returns only the key, so that another type never plans a replace", async () => {
    mock(() => list(["category", "Number"]));

    await expect(metadataIndex.read!(key)).resolves.toEqual(key);
  });

  it.each([
    ["the list lacks the property", () => list(["Category", "String"])],
    ["the Vectorize index is missing", indexMissing],
    ["the Vectorize index was deleted", indexDeleted],
  ])("is not found when %s", async (_name, response) => {
    mock(response);

    await expect(metadataIndex.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("doesn't take a permission error for a missing metadata index", async () => {
    mock(() => fail(403, 10000, "Authentication error"));

    await expect(metadataIndex.read!(key)).rejects.toMatchObject({
      status: 403,
      message: "Authentication error",
    });
  });
});

describe("delete", () => {
  const remove = (context?: typeof queued) =>
    metadataIndex.delete(key, {} as any, context);

  it("sends the delete, and waits", async () => {
    mock(() => list());

    const error = await failure(remove());

    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect(error.callbackContext).toEqual(queued);
    expect(sent()).toEqual([`POST ${URL}/delete`]);
    expect(JSON.parse(calls[0]!.body as string)).toEqual({
      propertyName: "category",
    });
  });

  it("waits while the list has the metadata index", async () => {
    mock(() => list(["category", "String"]));

    const error = await failure(remove(queued));

    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect(error.callbackContext).toEqual(queued);
    expect(sent()).toEqual([`GET ${URL}/list`]);
  });

  it("finishes when two checks in a row don't list it", async () => {
    mock(() => list(["price", "Number"]));

    const first = await failure(remove(queued));
    expect(first).toBeInstanceOf(ResourceOperationPendingError);
    expect(first.callbackContext).toEqual(seen);

    await expect(remove(seen)).resolves.toBeUndefined();
  });

  it("starts over when the list returns the old data again", async () => {
    mock(() => list(["category", "String"]));

    const error = await failure(remove(seen));

    expect(error.callbackContext).toEqual(queued);
  });

  it("finishes when the Vectorize index is gone", async () => {
    mock(indexDeleted);

    await expect(remove(queued)).resolves.toBeUndefined();
  });

  it.each([
    [
      "metadata index",
      () =>
        fail(400, 40005, "metadata index with name=category does not exist"),
    ],
    ["Vectorize index", indexMissing],
  ])("finishes at once when the %s doesn't exist", async (_name, response) => {
    mock(() => list(), response);

    await expect(remove()).resolves.toBeUndefined();
  });

  it.each(listErrors)(
    "keeps waiting, and doesn't send the delete again, after %s of the list",
    async (_name, response) => {
      mock(response);

      const error = await failure(remove(seen));

      expect(error).toBeInstanceOf(ResourceOperationPendingError);
      expect(error.callbackContext).toEqual(queued);
      expect(sent()).toEqual([`GET ${URL}/list`]);
    },
  );
});

describe("the config of a VectorizeMetadataIndex", () => {
  it.each(["category", "product.category", "a b/é", "price$", "é".repeat(256)])(
    "accepts the property %s",
    (PropertyName) => {
      expect(() => declare({ PropertyName })).not.toThrow();
    },
  );

  it.each([
    ["", "can't be empty"],
    ["é".repeat(257), "at most 512 bytes"],
    ["$category", "can't start with a dollar sign"],
    ['"category"', "can't contain a double quote"],
    [".category", "can contain one dot"],
    ["category.", "can contain one dot"],
    ["a.b.c", "can contain one dot"],
    ["a..b", "can contain one dot"],
  ])("rejects the property %j", (PropertyName, message) => {
    expect(() => declare({ PropertyName })).toThrow(message);
  });

  it.each(["String", "bool", "integer"])("rejects the type %s", (IndexType) => {
    expect(() => declare({ IndexType })).toThrow("IndexType");
  });
});

describe("a change to a VectorizeMetadataIndex", () => {
  const indexParams = {
    AccountId: "acc",
    IndexName: "products",
    Config: { dimensions: 768, metric: "cosine" },
  };

  const plan = async (
    changes: object,
    overrides?: Overrides,
    indexChanges?: object,
  ) => {
    const { index, metadataIndex } = declare(changes, indexChanges);
    const { nodes } = await createPlan({
      app: "app",
      stage: "test",
      resources: [index, metadataIndex],
      state: stateWith([
        record(
          "cloudflare:vectorize-index:index:products",
          "VectorizeIndex",
          indexParams,
          [],
        ),
        record(
          "cloudflare:vectorize-metadata-index:metadata:category",
          "VectorizeMetadataIndex",
          params,
          ["cloudflare:vectorize-index:index:products"],
        ),
      ]),
      driftDetection: false,
      deploymentId: "app:test",
      overrides,
    });
    return nodes.find(
      (node) =>
        node.id === "cloudflare:vectorize-metadata-index:metadata:category",
    );
  };

  it.each([{ IndexType: "number" }, { PropertyName: "brand" }])(
    "is refused, as it would drop the indexed values: %j",
    async (changes) => {
      await expect(plan(changes)).rejects.toThrow(
        "cloudflare:vectorize-metadata-index:metadata:category: Cloudflare can't change a metadata index",
      );
    },
  );

  it("is refused with only --replace, also when no param changes", async () => {
    await expect(
      plan(
        {},
        {
          replace: [
            { id: "cloudflare:vectorize-metadata-index:metadata:category" },
          ],
        },
      ),
    ).rejects.toThrow(
      "pass --override-loss-protection cloudflare:vectorize-metadata-index:metadata:category",
    );
  });

  it("replaces it with --override-loss-protection, and deletes the old one first", async () => {
    await expect(
      plan(
        { IndexType: "number" },
        {
          replace: [
            { id: "cloudflare:vectorize-metadata-index:metadata:category" },
          ],
          overrideLossProtection: [
            "cloudflare:vectorize-metadata-index:metadata:category",
          ],
        },
      ),
    ).resolves.toMatchObject({
      decision: "replace",
      replaceOrder: "delete-first",
    });
  });

  it.each([
    { Config: { dimensions: 1536, metric: "cosine" } },
    { IndexName: "renamed" },
  ])(
    "needs no flag of its own when the Vectorize index is replaced: %j",
    async (indexChanges) => {
      await expect(
        plan(
          {},
          {
            replace: [{ id: "cloudflare:vectorize-index:index:products" }],
            overrideLossProtection: [
              "cloudflare:vectorize-index:index:products",
            ],
          },
          indexChanges,
        ),
      ).resolves.toMatchObject({
        decision: "replace",
        replacedDependency: "cloudflare:vectorize-index:index:products",
      });
    },
  );
});

function record(id: string, type: string, params: object, dependsOn: string[]) {
  return {
    version: 1,
    id,
    type: `cloudflare/vectorize/${type}`,
    provider: "@notation/cloudflare/resources",
    config: {},
    params,
    output: params,
    dependsOn,
    lastOperation: "create" as const,
    lastOperationAt: "2026-12-01T00:00:00.000Z",
  } as any;
}

function stateWith(records: any[]) {
  return {
    get: async (id: string) => records.find((record) => record.id === id),
    values: async () => records,
  };
}
