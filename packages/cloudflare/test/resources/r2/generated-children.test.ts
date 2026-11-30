import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { R2LifecycleRule } from "src/resources/r2/generated/r2-lifecycle-rule";
import { R2PublicAccess } from "src/resources/r2/generated/r2-public-access";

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

const ok = (result: unknown = {}) =>
  Response.json({ success: true, errors: [], result });

const fail = (status: number, code: number, message = "failed") =>
  Response.json(
    { success: false, errors: [{ code, message }], result: null },
    { status },
  );

const noSuchBucket = () =>
  fail(404, 10006, "The specified bucket does not exist.");

const BUCKET =
  "https://api.cloudflare.com/client/v4/accounts/acc/r2/buckets/uploads";

const bucketKey = {
  AccountId: "acc",
  BucketName: "uploads",
  Jurisdiction: "default" as const,
};

beforeEach(() => {
  calls = [];
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("R2LifecycleRule", () => {
  const key = { ...bucketKey, RuleId: "expire-logs" };
  const params = {
    ...key,
    Enabled: true,
    Prefix: "logs/",
    DeleteObjectsTransition: {
      condition: { type: "Age" as const, maxAge: 2592000 },
    },
  };
  const apiRule = {
    id: "expire-logs",
    enabled: true,
    conditions: { prefix: "logs/" },
    deleteObjectsTransition: { condition: { type: "Age", maxAge: 2592000 } },
  };
  const defaultRule = {
    id: "Default Multipart Abort Rule",
    enabled: true,
    conditions: {},
    abortMultipartUploadsTransition: {
      condition: { type: "Age", maxAge: 604800 },
    },
  };
  const rule = new R2LifecycleRule("rule", {
    config: { RuleId: "expire-logs", Enabled: true },
    dependencies: {} as any,
  });

  it("adds the rule to the bucket's rules and keeps the others", async () => {
    mockResponses([ok({ rules: [defaultRule] }), ok()]);

    await rule.create(params);

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["GET", `${BUCKET}/lifecycle`],
      ["PUT", `${BUCKET}/lifecycle`],
    ]);
    expect(calls[1]!.body).toEqual({ rules: [defaultRule, apiRule] });
    expect(calls[1]!.headers["cf-r2-jurisdiction"]).toBe("default");
  });

  it("doesn't take over a rule with the same id", async () => {
    mockResponses([ok({ rules: [apiRule] })]);

    await expect(rule.create(params)).rejects.toThrow("already has");
    expect(calls).toHaveLength(1);
  });

  it("fails to create a rule in a bucket that doesn't exist", async () => {
    mockResponses([noSuchBucket()]);

    await expect(rule.create(params)).rejects.toThrow("doesn't exist");
  });

  it("reports a create whose PUT got a server error as unknown", async () => {
    mockResponses([ok({ rules: [] }), fail(500, 10001)]);

    await expect(rule.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("reads the rule from the bucket's rules", async () => {
    mockResponses([ok({ rules: [defaultRule, apiRule] })]);

    await expect(rule.read!(key)).resolves.toEqual(params);
  });

  it.each([
    ["the rule is missing", () => ok({ rules: [defaultRule] })],
    ["the bucket is missing", noSuchBucket],
  ])("reads as not found when %s", async (_, response) => {
    mockResponses([response()]);

    await expect(rule.read!(key)).rejects.toBeInstanceOf(ResourceNotFoundError);
  });

  it("replaces the rule in place on update", async () => {
    mockResponses([ok({ rules: [apiRule, defaultRule] }), ok()]);

    await rule.update!(key, {} as any, { ...params, Enabled: false }, params);

    expect(calls[1]!.body).toEqual({
      rules: [{ ...apiRule, enabled: false }, defaultRule],
    });
  });

  it("removes only its rule on delete", async () => {
    mockResponses([ok({ rules: [apiRule, defaultRule] }), ok()]);

    await rule.delete(key, {} as any);

    expect(calls[1]!.body).toEqual({ rules: [defaultRule] });
  });

  it.each([
    ["the rule is gone", () => ok({ rules: [defaultRule] })],
    ["the bucket is gone", noSuchBucket],
  ])("makes no PUT on delete when %s", async (_, response) => {
    mockResponses([response()]);

    await rule.delete(key, {} as any);

    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });
});

describe("R2PublicAccess", () => {
  const access = new R2PublicAccess("access", {
    config: {},
    dependencies: {} as any,
  });

  it("turns r2.dev access on at create", async () => {
    mockResponses([ok({ enabled: true })]);

    await access.create(bucketKey);

    expect(calls[0]).toMatchObject({
      method: "PUT",
      url: `${BUCKET}/domains/managed`,
      body: { enabled: true },
    });
  });

  it("turns r2.dev access off at delete, and ignores a deleted bucket", async () => {
    mockResponses([ok({ enabled: false }), noSuchBucket()]);

    await access.delete(bucketKey, {} as any);
    await access.delete(bucketKey, {} as any);

    expect(calls[0]!.body).toEqual({ enabled: false });
  });

  it("reads the domain while access is on", async () => {
    mockResponses([
      ok({ enabled: true, domain: "pub-abc.r2.dev", bucketId: "abc" }),
    ]);

    await expect(access.read!(bucketKey)).resolves.toEqual({
      ...bucketKey,
      Domain: "pub-abc.r2.dev",
      BucketId: "abc",
    });
  });

  it.each([
    ["access is off", () => ok({ enabled: false, domain: "pub-abc.r2.dev" })],
    ["the bucket is missing", noSuchBucket],
  ])("reads as not found when %s", async (_, response) => {
    mockResponses([response()]);

    await expect(access.read!(bucketKey)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });
});
