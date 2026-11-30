import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as r2 from "src/resources/r2/generated/r2-bucket.api";
import { send } from "src/api/operation";

type Call = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
};
let calls: Call[];

function mockFetch(respond: () => Response) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    calls.push({
      method: init?.method ?? "GET",
      url: String(url),
      headers: init?.headers as Record<string, string>,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return respond();
  });
}

const ok = (result: unknown = null) =>
  Response.json({ success: true, errors: [], result });

const fail = (status: number, code: number, message = "failed") =>
  Response.json(
    { success: false, errors: [{ code, message }], result: null },
    { status },
  );

beforeEach(() => {
  calls = [];
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const API = "https://api.cloudflare.com/client/v4";

describe("R2Bucket", () => {
  const key = {
    AccountId: "acc",
    BucketName: "assets",
    Jurisdiction: "eu" as const,
  };

  it("creates a bucket with the name in the body and the jurisdiction in a header", async () => {
    mockFetch(() => ok({ name: "assets" }));
    await send(
      r2.createBucket,
      r2.createRequest({ ...key, StorageClass: "Standard" }),
    );
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: `${API}/accounts/acc/r2/buckets`,
      headers: { "cf-r2-jurisdiction": "eu" },
      body: { name: "assets", storageClass: "Standard" },
    });
  });

  it("patches the storage class in a header, without a body", async () => {
    mockFetch(() => ok({}));
    await send(
      r2.patchBucket,
      r2.updateRequest(key, { StorageClass: "InfrequentAccess" }),
    );
    expect(calls[0]).toMatchObject({
      method: "PATCH",
      url: `${API}/accounts/acc/r2/buckets/assets`,
      headers: {
        "cf-r2-storage-class": "InfrequentAccess",
        "cf-r2-jurisdiction": "eu",
      },
      body: undefined,
    });
  });

  it("explains a delete of a bucket that has objects", async () => {
    mockFetch(() =>
      fail(409, 10008, "The bucket you tried to delete is not empty"),
    );
    await expect(send(r2.deleteBucket, r2.keyRequest(key))).rejects.toThrow(
      "Cloudflare only deletes an empty bucket",
    );
  });
});
