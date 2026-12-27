import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { R2Catalog } from "src/resources/r2/r2-catalog";
import { calls, fail, mockFetch, ok } from "../mock-api";

const URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/basin-catalog/app--dev--lake";

const key = {
  AccountId: "acc",
  BucketName: "app--dev--lake",
  Jurisdiction: "default" as const,
};
const params = { ...key, Status: "active" as const };
const outputs = {
  CatalogName: "acc_app--dev--lake",
  CatalogUri: "https://catalog.cloudflarestorage.com/acc/app--dev--lake",
};

const catalog = new R2Catalog("bucket:lake:catalog", {
  config: {},
  dependencies: {} as any,
});

const enabled = () =>
  ok({ id: "c1", name: outputs.CatalogName, catalog_uri: outputs.CatalogUri });
const stored = ({ status = "active", credential_status = "absent" } = {}) =>
  ok({
    id: "c1",
    name: outputs.CatalogName,
    bucket: key.BucketName,
    status,
    jurisdiction: "default",
    catalog_uri: outputs.CatalogUri,
    maintenance_config: {
      interval: "1h",
      compaction: { state: "enabled", target_size_mb: "128" },
      snapshot_expiration: {
        state: "disabled",
        min_snapshots_to_keep: 100,
        max_snapshot_age: "7d",
      },
    },
    credential_status,
  });
const noContent = () => new Response(null, { status: 204 });
const noCatalog = () => fail(404, 40401, "Warehouse not found");
const noBucket = () =>
  fail(404, 40406, `R2 bucket not found: acc/${key.BucketName}`);
const serverError = () => fail(500, 777, "internal service error");

const mockResponses = (responses: Response[]) =>
  mockFetch(() => responses.shift()!);

const requests = () =>
  calls.map(({ method, url, body }) => ({
    method,
    url,
    body: body === undefined ? undefined : JSON.parse(body as string),
  }));

const enable = (body: object) => ({
  method: "POST",
  url: `${URL}/enable`,
  body,
});

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("R2Catalog", () => {
  it("enables the catalog of a bucket that has none", async () => {
    mockResponses([noCatalog(), enabled()]);

    await catalog.create(params);

    expect(requests()).toEqual([
      { method: "GET", url: URL, body: undefined },
      enable({ jurisdiction: "default" }),
    ]);
  });

  it("stores the token when it enables the catalog", async () => {
    mockResponses([noCatalog(), enabled()]);

    await catalog.create({ ...params, Token: "maintenance" });

    expect(requests()[1]).toEqual(
      enable({
        jurisdiction: "default",
        credential: { token: "maintenance" },
      }),
    );
  });

  it("doesn't take over a catalog that exists, enabled or disabled", async () => {
    for (const status of ["active", "inactive"]) {
      mockResponses([stored({ status })]);

      await expect(catalog.create(params)).rejects.toThrow(
        "The bucket name app--dev--lake in the Cloudflare account acc already has a catalog.",
      );
    }
    expect(calls.map(({ method }) => method)).toEqual(["GET", "GET"]);
  });

  it("fails the second of two R2Catalogs created for a bucket at once", async () => {
    let exists = false;
    mockFetch(async ({ method }) => {
      const found = exists;
      if (method === "POST") exists = true;
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (method === "POST") return enabled();
      return found ? stored() : noCatalog();
    });

    const results = await Promise.allSettled([
      catalog.create(params),
      catalog.create(params),
    ]);

    expect(results.map(({ status }) => status)).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(calls.map(({ method }) => method)).toEqual(["GET", "POST", "GET"]);
  });

  it("reports a create that finds no bucket as pending without a callback context, as it enabled nothing", async () => {
    mockResponses([noCatalog(), noBucket()]);

    const error = await catalog.create(params).catch((e: unknown) => e);

    expect(ResourceOperationPendingError.is(error)).toBe(true);
    expect(error).toMatchObject({
      retryAfterMs: 2_000,
      callbackContext: undefined,
    });
  });

  it("reports a create as unknown only when enable got the server error", async () => {
    mockResponses([noCatalog(), serverError()]);
    await expect(catalog.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );

    mockFetch(() => serverError());
    await expect(catalog.create(params)).rejects.not.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("reports a refused token as a failure, not as an unknown create", async () => {
    const message = `The provided credential for warehouse=${outputs.CatalogName} is not valid`;
    mockResponses([noCatalog(), fail(400, 30004, message)]);

    const error = await catalog
      .create({ ...params, Token: "wrong" })
      .catch((e: unknown) => e);

    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect((error as Error).message).toContain(message);
  });

  it("reads the catalog, and its status", async () => {
    mockResponses([stored(), stored({ status: "inactive" })]);

    await expect(catalog.read!(key)).resolves.toStrictEqual({
      ...params,
      ...outputs,
    });
    await expect(catalog.read!(key)).resolves.toMatchObject({
      Status: "inactive",
    });
  });

  it("reads the token of the params while Cloudflare has one, and null when it has none", async () => {
    const withToken = { ...params, Token: "maintenance" };
    mockResponses([stored({ credential_status: "present" }), stored()]);

    await expect(
      catalog.read!(key, undefined, withToken),
    ).resolves.toMatchObject({ Token: "maintenance" });
    await expect(
      catalog.read!(key, undefined, withToken),
    ).resolves.toMatchObject({ Token: null });
  });

  it("reads as not found when the bucket has no catalog", async () => {
    mockResponses([noCatalog()]);

    await expect(catalog.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("sends the token on update only when the patch has it", async () => {
    mockResponses([enabled(), enabled()]);

    await catalog.update!(key, params, params, {} as any);
    await catalog.update!(
      key,
      { ...params, Token: "rotated" },
      { ...params, Token: "rotated" },
      {} as any,
    );

    expect(requests()).toEqual([
      enable({ jurisdiction: "default" }),
      enable({ jurisdiction: "default", credential: { token: "rotated" } }),
    ]);
  });

  it("deletes the catalog without force, and takes a missing one as deleted", async () => {
    mockResponses([noContent(), noCatalog()]);

    await catalog.delete(key, {} as any);
    await catalog.delete(key, {} as any);

    const deletion = {
      method: "POST",
      url: `${URL}/delete`,
      body: undefined,
    };
    expect(requests()).toEqual([deletion, deletion]);
  });

  it("explains how to delete a catalog that has namespaces", async () => {
    mockResponses([
      fail(409, 10409, "WarehouseNotEmpty: Warehouse is not empty"),
    ]);

    await expect(catalog.delete(key, {} as any)).rejects.toThrow(
      "still has namespaces or tables, and deploy deletes only an empty catalog.",
    );
  });

  it("refuses to remove the token, unless the catalog is replaced or removed", () => {
    const reject = R2Catalog.rejectChange!;
    const previous = { ...params, Token: "maintenance" };

    expect(reject(previous, params, { replace: false })).toMatch(
      /^Cloudflare can't remove the API token from the catalog of the bucket app--dev--lake\./,
    );
    expect(
      reject(previous, { ...params, Token: "other" }, { replace: false }),
    ).toBeUndefined();
    expect(reject(params, params, { replace: false })).toBeUndefined();
    expect(reject(previous, params, { replace: true })).toBeUndefined();
    expect(reject(previous, undefined, { replace: false })).toBeUndefined();
  });
});
