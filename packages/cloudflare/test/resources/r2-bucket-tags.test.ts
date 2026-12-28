import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { R2BucketTags } from "src/resources/r2/r2-bucket-tags";
import { calls, fail, mockFetch, ok } from "../mock-api";

const TAGS_URL = "https://api.cloudflare.com/client/v4/accounts/acc/tags";
const BUCKET_QUERY = "resource_id=app--dev--uploads&resource_type=r2_bucket";

const UNTAGGED = "v1:RBNvo1WzZ4oRRq0W9-hkng";

const key = { AccountId: "acc", BucketName: "app--dev--uploads" };
const Tags = { team: "platform", "équipe.x-1_": "Å ü!", blank: "" };
const params = { ...key, Tags };

const bucketTags = new R2BucketTags("bucket:uploads:tags", {
  config: { Tags },
  dependencies: {} as any,
});

const stored = (tags: Record<string, string>, etag = "v1:tagged") =>
  ok({ type: "r2_bucket", id: key.BucketName, name: "", tags, etag });
const untagged = () => stored({}, UNTAGGED);
const noSuchBucket = () => fail(404, 1008, "Resource not found");
const changed = () =>
  fail(412, 1019, "ETag mismatch: resource has been modified");
const serverError = () => fail(500, 777, "internal service error");

let ifMatch: (string | null)[];

function mockResponses(responses: Response[]) {
  mockFetch((_call, headers) => {
    ifMatch.push(new Headers(headers).get("If-Match"));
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

const put = (tags: Record<string, string>) => ({
  method: "PUT",
  url: TAGS_URL,
  body: { resource_type: "r2_bucket", resource_id: key.BucketName, tags },
});

beforeEach(() => {
  calls.length = 0;
  ifMatch = [];
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("R2BucketTags", () => {
  it("tags a bucket that has no tags, on the condition that it still has none", async () => {
    mockResponses([untagged(), stored(Tags)]);

    await bucketTags.create(params);

    expect(requests()).toEqual([
      { method: "GET", url: `${TAGS_URL}?${BUCKET_QUERY}`, body: undefined },
      put(Tags),
    ]);
    expect(ifMatch).toEqual([null, UNTAGGED]);
  });

  it("doesn't replace tags that exist", async () => {
    mockResponses([stored({ theirs: "1" })]);

    await expect(bucketTags.create(params)).rejects.toThrow(
      "The bucket app--dev--uploads in the Cloudflare account acc already has tags.",
    );
    expect(methods()).toEqual(["GET"]);
  });

  it("fails when the bucket gets tags between the check and the PUT", async () => {
    mockResponses([untagged(), changed()]);

    await expect(bucketTags.create(params)).rejects.toThrow("already has tags");
  });

  it("fails the second of two R2BucketTags created for a bucket at once", async () => {
    let tagged = false;
    // Accepts every PUT, as Cloudflare can for two that arrive together.
    mockFetch(async ({ method }) => {
      const found = tagged;
      if (method === "PUT") tagged = true;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return method === "PUT" || found ? stored(Tags) : untagged();
    });

    const results = await Promise.allSettled([
      bucketTags.create(params),
      bucketTags.create(params),
    ]);

    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(methods()).toEqual(["GET", "PUT", "GET"]);
  });

  it("reports a create that finds no bucket as pending without a callback context, as it wrote nothing", async () => {
    mockResponses([untagged(), noSuchBucket()]);

    const error = await bucketTags.create(params).catch((e: unknown) => e);

    expect(ResourceOperationPendingError.is(error)).toBe(true);
    expect(error).toMatchObject({
      retryAfterMs: 2_000,
      callbackContext: undefined,
    });
  });

  it("reports a create whose PUT got a server error as unknown", async () => {
    mockResponses([untagged(), serverError()]);

    await expect(bucketTags.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("doesn't report a create whose check got a server error as unknown", async () => {
    mockFetch(() => serverError());

    const error = await bucketTags.create(params).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(methods()).not.toContain("PUT");
  });

  it("reads the tags", async () => {
    mockResponses([stored(Tags)]);

    await expect(bucketTags.read!(key)).resolves.toStrictEqual(params);
  });

  it("reads as not found when the bucket has no tags", async () => {
    mockResponses([untagged()]);

    await expect(bucketTags.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("replaces every tag on update", async () => {
    mockResponses([stored({ env: "prod" })]);
    const next = { ...key, Tags: { env: "prod" } };

    await bucketTags.update!(key, next, next, {} as any);

    expect(requests()).toEqual([put({ env: "prod" })]);
  });

  it("reports an update that finds no bucket as pending", async () => {
    mockResponses([noSuchBucket()]);

    const error = await bucketTags.update!(
      key,
      params,
      params,
      {} as any,
    ).catch((e: unknown) => e);

    expect(ResourceOperationPendingError.is(error)).toBe(true);
  });

  it("deletes the tags", async () => {
    mockResponses([new Response(null, { status: 204 })]);

    await bucketTags.delete(key, {} as any);

    expect(requests()).toEqual([
      { method: "DELETE", url: `${TAGS_URL}?${BUCKET_QUERY}`, body: undefined },
    ]);
  });
});
