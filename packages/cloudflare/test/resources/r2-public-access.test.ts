import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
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
      headers: Object.fromEntries(new Headers(init?.headers)),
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

// After the PUT, create is pending until reads that return the access as it
// was before are over.
async function expectTurnedOn(created: Promise<unknown>) {
  const error = await created.catch((e: unknown) => e);
  expect(ResourceOperationPendingError.is(error)).toBe(true);
  expect(error).toMatchObject({
    retryAfterMs: 30_000,
    callbackContext: { TurnedOn: true },
  });
}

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
    mockResponses([
      ok({ enabled: false, domain, bucketId }),
      ok({ enabled: true, domain, bucketId }),
    ]);

    await expectTurnedOn(access.create(key));

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["GET", MANAGED_URL],
      ["PUT", MANAGED_URL],
    ]);
    expect(calls[1]!.body).toEqual({ enabled: true });
    expect(calls.map((call) => call.headers["cf-r2-jurisdiction"])).toEqual([
      "eu",
      "eu",
    ]);
  });

  it("makes no call in the attempt after the PUT", async () => {
    mockResponses([]);

    await access.create(key, { TurnedOn: true });

    expect(calls).toEqual([]);
  });

  describe("when the access reads as on", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("reads again every 2 seconds, and turns the domain on at the first read that shows it off, as a stale read can show access that was just turned off", async () => {
      mockResponses([
        ok({ enabled: true, domain, bucketId }),
        ok({ enabled: true, domain, bucketId }),
        ok({ enabled: false, domain, bucketId }),
        ok({ enabled: true, domain, bucketId }),
      ]);

      const created = expectTurnedOn(access.create(key));
      await vi.advanceTimersByTimeAsync(4_000);
      await created;

      expect(calls.map((call) => call.method)).toEqual([
        "GET",
        "GET",
        "GET",
        "PUT",
      ]);
    });

    it("doesn't take over public access that reads as on for 40 seconds", async () => {
      mockResponses(
        Array.from({ length: 21 }, () =>
          ok({ enabled: true, domain, bucketId }),
        ),
      );

      const created = access.create(key).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(40_000);

      expect(await created).toMatchObject({
        message: `The bucket app--dev--uploads in the eu jurisdiction of the Cloudflare account acc already has public access through ${domain}. Turn it off in the dashboard and deploy again, or remove the R2PublicAccess resource.`,
      });
      expect(calls).toHaveLength(21);
      expect(calls.every((call) => call.method === "GET")).toBe(true);
    });
  });

  describe("while Cloudflare answers that a new bucket doesn't exist", () => {
    it("reports the create as pending without a callback context, and the next attempt checks again and turns the domain on", async () => {
      mockResponses([
        noSuchBucket(),
        ok({ enabled: false, domain, bucketId }),
        ok({ enabled: true, domain, bucketId }),
      ]);

      const error = await access.create(key).catch((e: unknown) => e);
      expect(ResourceOperationPendingError.is(error)).toBe(true);
      expect(error).toMatchObject({
        message:
          "Cloudflare answers that the bucket app--dev--uploads doesn't exist, which it can for a few seconds after the bucket's create.",
        retryAfterMs: 2_000,
        callbackContext: undefined,
      });

      await expectTurnedOn(access.create(key));

      expect(calls.map((call) => call.method)).toEqual(["GET", "GET", "PUT"]);
    });

    it("reports a create whose PUT finds no bucket as pending without a callback context, as the PUT wrote nothing", async () => {
      mockResponses([ok({ enabled: false, domain, bucketId }), noSuchBucket()]);

      const error = await access.create(key).catch((e: unknown) => e);
      expect(ResourceOperationPendingError.is(error)).toBe(true);
      expect(error).toMatchObject({ callbackContext: undefined });
    });
  });

  it("reports a create whose PUT got a server error as unknown", async () => {
    mockResponses([
      ok({ enabled: false, domain, bucketId }),
      Response.json(
        { success: false, errors: [{ code: 10001, message: "internal" }] },
        { status: 500 },
      ),
    ]);

    await expect(access.create(key)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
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
});
