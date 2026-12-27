import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { R2CorsPolicy } from "src/resources/r2/r2-cors-policy";
import { calls, fail, mockFetch, ok } from "../mock-api";

const CORS_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/r2/buckets/app--dev--uploads/cors";

const key = {
  AccountId: "acc",
  BucketName: "app--dev--uploads",
  Jurisdiction: "eu" as const,
};

const Rules = [
  {
    Id: "uploads",
    Allowed: {
      Methods: ["GET" as const, "PUT" as const],
      Origins: ["https://example.com", "https://*.example.com"],
      Headers: ["Content-Type"],
    },
    ExposeHeaders: ["ETag"],
    MaxAgeSeconds: 0,
  },
  { Allowed: { Methods: ["HEAD" as const], Origins: ["*"] } },
];

const apiRules = [
  {
    id: "uploads",
    allowed: {
      methods: ["GET", "PUT"],
      origins: ["https://example.com", "https://*.example.com"],
      headers: ["Content-Type"],
    },
    exposeHeaders: ["ETag"],
    maxAgeSeconds: 0,
  },
  { allowed: { methods: ["HEAD"], origins: ["*"] } },
];

const params = { ...key, Rules };

const policy = new R2CorsPolicy("bucket:uploads:cors", {
  config: { Rules },
  dependencies: {} as any,
});

const noSuchPolicy = () =>
  fail(404, 10059, "The CORS configuration does not exist.");
const noSuchBucket = () =>
  fail(404, 10006, "The specified bucket does not exist.");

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

describe("R2CorsPolicy", () => {
  it("sets the rules of a bucket that has no policy, in the bucket's jurisdiction", async () => {
    mockResponses([noSuchPolicy(), ok({})]);

    await policy.create(params);

    expect(requests()).toEqual([
      { method: "GET", url: CORS_URL, body: undefined },
      { method: "PUT", url: CORS_URL, body: { rules: apiRules } },
    ]);
    expect(jurisdictions).toEqual(["eu", "eu"]);
  });

  it("doesn't replace a policy that exists", async () => {
    mockResponses([ok({ rules: apiRules })]);

    await expect(policy.create(params)).rejects.toThrow(
      "The bucket app--dev--uploads in the eu jurisdiction of the Cloudflare account acc already has a CORS policy.",
    );
    expect(methods()).toEqual(["GET"]);
  });

  it("fails the second of two policies created for a bucket at once", async () => {
    let stored = false;
    mockFetch(async ({ method }) => {
      const found = stored;
      if (method === "PUT") stored = true;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return method === "PUT" || found ? ok({ rules: [] }) : noSuchPolicy();
    });

    const results = await Promise.allSettled([
      policy.create(params),
      policy.create(params),
    ]);

    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(methods()).toEqual(["GET", "PUT", "GET"]);
  });

  it.each([
    ["check", () => [noSuchBucket()]],
    ["PUT", () => [noSuchPolicy(), noSuchBucket()]],
  ])(
    "reports a create whose %s finds no bucket as pending without a callback context, as it wrote nothing",
    async (_, responses) => {
      mockResponses(responses());

      const error = await policy.create(params).catch((e: unknown) => e);

      expect(ResourceOperationPendingError.is(error)).toBe(true);
      expect(error).toMatchObject({
        retryAfterMs: 2_000,
        callbackContext: undefined,
      });
    },
  );

  const serverError = () =>
    fail(500, 10001, "We encountered an internal error. Please try again.");

  it("reports a create whose PUT got a server error as unknown", async () => {
    mockResponses([noSuchPolicy(), serverError()]);

    await expect(policy.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("doesn't report a create whose check got a server error as unknown", async () => {
    mockFetch(() => serverError());

    const error = await policy.create(params).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(methods()).not.toContain("PUT");
  });

  it("reads the rules, without the properties that a rule doesn't have", async () => {
    mockResponses([ok({ rules: apiRules })]);

    // `toStrictEqual` tells an `undefined` property from an absent one.
    await expect(policy.read!(key)).resolves.toStrictEqual(params);
  });

  it.each([
    ["policy", noSuchPolicy()],
    ["bucket", noSuchBucket()],
  ])("reads as not found when the %s is missing", async (_, response) => {
    mockResponses([response]);

    await expect(policy.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("replaces every rule on update", async () => {
    mockResponses([ok({})]);
    const next = { ...key, Rules: [Rules[1]!] };

    await policy.update!(key, next, next, {} as any);

    expect(requests()).toEqual([
      { method: "PUT", url: CORS_URL, body: { rules: [apiRules[1]] } },
    ]);
  });

  it("reports an update that finds no bucket as pending", async () => {
    mockResponses([noSuchBucket()]);

    const error = await policy.update!(key, params, params, {} as any).catch(
      (e: unknown) => e,
    );

    expect(ResourceOperationPendingError.is(error)).toBe(true);
  });

  it("deletes the policy", async () => {
    mockResponses([ok({})]);

    await policy.delete(key, {} as any);

    expect(requests()).toEqual([
      { method: "DELETE", url: CORS_URL, body: undefined },
    ]);
  });

  it("succeeds on delete when the bucket is gone", async () => {
    mockResponses([noSuchBucket()]);

    await expect(policy.delete(key, {} as any)).resolves.toBeUndefined();
  });
});

describe("the validator of Rules", () => {
  const isValid = (rules: unknown) => {
    const result = policy.schema.Rules.value["~standard"].validate(rules);
    return !("issues" in result && result.issues);
  };
  const rule = (allowed: object = {}, rest: object = {}) => ({
    Allowed: { Methods: ["GET"], Origins: ["*"], ...allowed },
    ...rest,
  });

  it.each([
    "*",
    "https://example.com",
    "https://*.example.com",
    "https://*",
    "https://example.com:8443",
    "https://example.com:80",
    "http://localhost:3000",
    "http://192.168.*.1:3000",
    "http://*:3000",
    "http://localhost:65535",
    "http://[::1]",
    "http://[::1]:3000",
    "https://xn--bcher-kva.example",
    // Cloudflare ignores case in an origin with a wildcard.
    "https://*.Example.com",
    "chrome-extension://abcdef",
    "capacitor://MyApp",
    "capacitor://localhost:8080",
  ])("accepts the origin %s", (origin) => {
    expect(isValid([rule({ Origins: [origin] })])).toBe(true);
  });

  it.each([
    "",
    "null",
    "example.com",
    "*.example.com",
    "*://example.com",
    "https://*.*.com",
    " https://example.com",
    "https://example.com ",
    "https://example.com/",
    "https://example.com/path",
    "https://*.example.com/",
    "https://example.com?q",
    "https://user@example.com",
    "https://Example.com",
    "HTTPS://example.com",
    "https://bücher.example",
    "https://*.bücher.example",
    "https://example.com:443",
    "https://*.example.com:443",
    "http://example.com:80",
    "http://localhost:*",
    "http://localhost:30*",
    "https://example.com:*",
    "http://[::1]:*",
    "capacitor://localhost:*",
    "https://example.com:abc",
    "https://example.com:65536",
    "https://example.com:1:2",
    "http://::1:3000",
    "http://[::1",
    "http://:3000",
    // Cloudflare stores these, but a browser sends the port in another form.
    "https://example.com:",
    "https://example.com:0443",
    "https://example.com:08443",
  ])("refuses the origin %j", (origin) => {
    expect(isValid([rule({ Origins: [origin] })])).toBe(false);
  });

  it.each([
    ["no rules", []],
    ["101 rules", Array(101).fill(rule())],
    ["no methods", [rule({ Methods: [] })]],
    ["no origins", [rule({ Origins: [] })]],
    ["a repeated origin", [rule({ Origins: ["*", "https://a.com", "*"] })]],
    ["a method in lower case", [rule({ Methods: ["get"] })]],
    ["the method OPTIONS", [rule({ Methods: ["OPTIONS"] })]],
    ["an empty header", [rule({ Headers: [""] })]],
    ["a header with a space", [rule({ Headers: [" x-a"] })]],
    ["a header with two wildcards", [rule({ Headers: ["x-*-*"] })]],
    ["an empty exposed header", [rule({}, { ExposeHeaders: [""] })]],
    ["a fraction of a second", [rule({}, { MaxAgeSeconds: 1.5 })]],
    ["an unsafe integer", [rule({}, { MaxAgeSeconds: 1e21 })]],
    ["an undefined property", [rule({ Headers: undefined })]],
    ["an unknown property", [rule({}, { Bogus: 1 })]],
  ])("refuses %s", (_, rules) => {
    expect(isValid(rules)).toBe(false);
  });

  it("accepts 100 rules, repeated ids, empty header lists and header wildcards", () => {
    expect(isValid(Array(100).fill(rule({}, { Id: "same" })))).toBe(true);
    expect(isValid([rule({ Headers: [] }, { ExposeHeaders: [] })])).toBe(true);
    expect(isValid([rule({ Headers: ["*", "x-*"] })])).toBe(true);
  });
});
