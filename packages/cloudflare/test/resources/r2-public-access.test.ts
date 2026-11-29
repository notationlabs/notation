import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResourceNotFoundError } from "@notation/resource";
import { R2PublicAccess } from "src/resources/r2/r2-public-access";

type Call = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: any;
};
let calls: Call[];

function mockResponses(responses: Response[]) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    calls.push({
      method: init?.method ?? "GET",
      url: String(url),
      headers: { ...(init?.headers as Record<string, string>) },
      body: init?.body === undefined ? undefined : JSON.parse(init.body as any),
    });
    return responses.shift()!;
  });
}

const ok = (result: unknown) =>
  Response.json({ success: true, errors: [], result });

const noSuchBucket = () =>
  Response.json(
    {
      success: false,
      errors: [
        { code: 10006, message: "The specified bucket does not exist." },
      ],
      result: null,
    },
    { status: 404 },
  );

const MANAGED_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/r2/buckets/app--dev--uploads/domains/managed";

const key = {
  AccountId: "acc",
  BucketName: "app--dev--uploads",
  Jurisdiction: "eu" as const,
};

const bucketId = "0123456789abcdef0123456789abcdef";
const domain = `pub-${bucketId}.r2.dev`;

const access = new R2PublicAccess("bucket:uploads:public", {
  config: {},
  dependencies: {} as any,
});

beforeEach(() => {
  calls = [];
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("R2PublicAccess", () => {
  it("turns the r2.dev domain on, in the bucket's jurisdiction", async () => {
    mockResponses([ok({ enabled: true, domain, bucketId })]);

    await access.create(key);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "PUT",
      url: MANAGED_URL,
      body: { enabled: true },
    });
    expect(calls[0]!.headers["cf-r2-jurisdiction"]).toBe("eu");
  });

  it("reads the domain and URL", async () => {
    mockResponses([ok({ enabled: true, domain, bucketId })]);

    await expect(access.read!(key)).resolves.toEqual({
      ...key,
      Domain: domain,
      Url: `https://${domain}`,
    });
  });

  it.each([
    ["the domain is off", ok({ enabled: false, domain, bucketId })],
    ["the bucket is missing", noSuchBucket()],
  ])("reads as not found when %s", async (_, response) => {
    mockResponses([response]);

    await expect(access.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("turns the r2.dev domain off on delete", async () => {
    mockResponses([ok({ enabled: false, domain, bucketId })]);

    await access.delete(key, {} as any);

    expect(calls[0]).toMatchObject({ method: "PUT", body: { enabled: false } });
  });

  it("succeeds on delete when the bucket is gone", async () => {
    mockResponses([noSuchBucket()]);

    await expect(access.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("replaces create-first, since a replace always changes the key", () => {
    expect(access.replaceCreatesFirst).toBe(true);
  });
});
