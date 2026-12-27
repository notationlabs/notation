import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { R2LocalUploads } from "src/resources/r2/r2-local-uploads";
import { calls, fail, mockFetch, ok } from "../mock-api";

const LOCAL_UPLOADS_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/r2/buckets/app--dev--uploads/local-uploads";

const key = {
  AccountId: "acc",
  BucketName: "app--dev--uploads",
  Jurisdiction: "default" as const,
};

const localUploads = new R2LocalUploads("bucket:uploads:local", {
  config: {},
  dependencies: {} as any,
});

const on = () => ok({ enabled: true });
const off = () => ok({ enabled: false });
const noSuchBucket = () =>
  fail(404, 10006, "The specified bucket does not exist.");
const serverError = () =>
  fail(500, 10001, "We encountered an internal error. Please try again.");

let jurisdictions: (string | null)[];

function mockResponses(responses: Response[]) {
  mockFetch((_call, headers) => {
    jurisdictions.push(new Headers(headers).get("cf-r2-jurisdiction"));
    return responses.shift()!;
  });
}

const requests = () =>
  calls.map(({ method, url, body }) => ({
    method,
    url,
    body: body === undefined ? undefined : JSON.parse(body as string),
  }));

const methods = () => calls.map((call) => call.method);

beforeEach(() => {
  calls.length = 0;
  jurisdictions = [];
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("R2LocalUploads", () => {
  it("turns local uploads on for a bucket that has them off", async () => {
    mockResponses([off(), ok({})]);

    await localUploads.create(key);

    expect(requests()).toEqual([
      { method: "GET", url: LOCAL_UPLOADS_URL, body: undefined },
      { method: "PUT", url: LOCAL_UPLOADS_URL, body: { enabled: true } },
    ]);
    expect(jurisdictions).toEqual(["default", "default"]);
  });

  it("doesn't take over local uploads that are on", async () => {
    mockResponses([on()]);

    await expect(localUploads.create(key)).rejects.toThrow(
      "The bucket app--dev--uploads in the Cloudflare account acc already has local uploads on.",
    );
    expect(methods()).toEqual(["GET"]);
  });

  it("fails the second of two created for a bucket at once", async () => {
    let enabled = false;
    mockFetch(async ({ method }) => {
      const answer = { enabled };
      if (method === "PUT") enabled = true;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return ok(answer);
    });

    const results = await Promise.allSettled([
      localUploads.create(key),
      localUploads.create(key),
    ]);

    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(methods()).toEqual(["GET", "PUT", "GET"]);
  });

  it.each([
    ["check", () => [noSuchBucket()]],
    ["PUT", () => [off(), noSuchBucket()]],
  ])(
    "reports a create whose %s finds no bucket as pending without a callback context, as it wrote nothing",
    async (_, responses) => {
      mockResponses(responses());

      const error = await localUploads.create(key).catch((e: unknown) => e);

      expect(ResourceOperationPendingError.is(error)).toBe(true);
      expect(error).toMatchObject({
        retryAfterMs: 2_000,
        callbackContext: undefined,
      });
    },
  );

  it("reports a create whose PUT got a server error as unknown", async () => {
    mockResponses([off(), serverError()]);

    await expect(localUploads.create(key)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("doesn't report a create whose check got a server error as unknown", async () => {
    mockFetch(() => serverError());

    const error = await localUploads.create(key).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(methods()).not.toContain("PUT");
  });

  it("reads the key when local uploads are on", async () => {
    mockResponses([on()]);

    await expect(localUploads.read!(key)).resolves.toEqual(key);
  });

  it.each([
    ["local uploads are off", off()],
    ["the bucket is missing", noSuchBucket()],
  ])("reads as not found when %s", async (_, response) => {
    mockResponses([response]);

    await expect(localUploads.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("turns local uploads off on delete", async () => {
    mockResponses([ok({})]);

    await localUploads.delete(key, {} as any);

    expect(requests()).toEqual([
      { method: "PUT", url: LOCAL_UPLOADS_URL, body: { enabled: false } },
    ]);
  });

  it("succeeds on delete when the bucket is gone", async () => {
    mockResponses([noSuchBucket()]);

    await expect(localUploads.delete(key, {} as any)).resolves.toBeUndefined();
  });
});
