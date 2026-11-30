import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { R2Bucket } from "src/resources/r2/generated/r2-bucket";

type Call = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
};
let calls: Call[];

function mockFetch(respond: (call: Call) => Response) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const call = {
      method: init?.method ?? "GET",
      url: String(url),
      headers: init?.headers as Record<string, string>,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
    };
    calls.push(call);
    return respond(call);
  });
}

const ok = (result: unknown = null) =>
  Response.json({ success: true, errors: [], result });

const fail = (status: number, code: number) =>
  Response.json(
    { success: false, errors: [{ code, message: "failed" }], result: null },
    { status },
  );

const base = "https://api.cloudflare.com/client/v4/accounts/acc/r2/buckets";

beforeEach(() => {
  calls = [];
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("R2Bucket", () => {
  const bucket = new R2Bucket("assets", {
    config: {
      BucketName: "assets",
      Jurisdiction: "default",
      StorageClass: "Standard",
    },
  });
  const key = {
    AccountId: "acc",
    BucketName: "assets",
    Jurisdiction: "default" as const,
  };

  it("creates a bucket", async () => {
    mockFetch(() => ok({ name: "assets" }));

    await bucket.create({ ...key, StorageClass: "Standard" });

    expect(calls[0]).toMatchObject({
      method: "POST",
      url: base,
      headers: { "cf-r2-jurisdiction": "default" },
      body: { name: "assets", storageClass: "Standard" },
    });
  });

  it("reports a create whose response was a server error as unknown", async () => {
    mockFetch(() => fail(500, 10001));

    await expect(
      bucket.create({ ...key, StorageClass: "Standard" }),
    ).rejects.toBeInstanceOf(ResourceCreationUnknownError);
  });

  it("reads the storage class and creation date, but not the location", async () => {
    mockFetch(() =>
      ok({
        name: "assets",
        location: "WNAM",
        storage_class: "InfrequentAccess",
        creation_date: "2026-11-28T23:01:27.589Z",
      }),
    );

    const read = await bucket.read!(key);

    expect(read).toEqual({
      ...key,
      StorageClass: "InfrequentAccess",
      CreationDate: "2026-11-28T23:01:27.589Z",
    });
    expect(calls[0]!.url).toBe(`${base}/assets`);
  });

  it("reads a missing bucket as not found, and deletes it without an error", async () => {
    mockFetch(() => fail(404, 10006));

    await expect(bucket.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
    await expect(bucket.delete(key, {} as any)).resolves.toBeUndefined();
  });
});
