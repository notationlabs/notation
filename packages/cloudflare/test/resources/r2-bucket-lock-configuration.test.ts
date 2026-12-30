import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { R2BucketLockConfiguration } from "src/resources/r2/r2-bucket-lock-configuration";
import { calls, fail, mockFetch, ok } from "../mock-api";

const LOCK_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/r2/buckets/app--dev--uploads/lock";

const key = {
  AccountId: "acc",
  BucketName: "app--dev--uploads",
  Jurisdiction: "eu" as const,
};

const Rules = [
  {
    Id: "audit",
    Enabled: true,
    Prefix: "audit/",
    Condition: { Type: "Age" as const, MaxAgeSeconds: 3600 },
  },
  {
    Id: "hold",
    Enabled: false,
    Prefix: "",
    Condition: { Type: "Indefinite" as const },
  },
  {
    Id: "launch",
    Enabled: true,
    Condition: { Type: "Date" as const, Date: "2031-06-15T00:00:00.000Z" },
  },
];

const apiRules = [
  {
    id: "audit",
    enabled: true,
    prefix: "audit/",
    condition: { type: "Age", maxAgeSeconds: 3600 },
  },
  {
    id: "hold",
    enabled: false,
    prefix: "",
    condition: { type: "Indefinite" },
  },
  {
    id: "launch",
    enabled: true,
    condition: { type: "Date", date: "2031-06-15T00:00:00.000Z" },
  },
];

const params = { ...key, Rules };

const lock = new R2BucketLockConfiguration("bucket:uploads:lock", {
  config: { Rules },
  dependencies: {} as any,
});

const noRules = () => ok({ rules: [] });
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

describe("R2BucketLockConfiguration", () => {
  it("sets the rules of a bucket that has none, in the bucket's jurisdiction", async () => {
    mockResponses([noRules(), ok({})]);

    await lock.create(params);

    expect(requests()).toEqual([
      { method: "GET", url: LOCK_URL, body: undefined },
      { method: "PUT", url: LOCK_URL, body: { rules: apiRules } },
    ]);
    expect(jurisdictions).toEqual(["eu", "eu"]);
  });

  it("checks again after a throttled PUT before replacing lock rules", async () => {
    const limited = fail(429, 971);
    limited.headers.set("retry-after", "0");
    mockResponses([noRules(), limited, ok({ rules: apiRules })]);

    await expect(lock.create(params)).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
    await expect(lock.create(params)).rejects.toThrow("already has lock rules");
    expect(methods()).toEqual(["GET", "PUT", "GET"]);
  });

  it("leaves the outcome unknown after losing the PUT reply", async () => {
    mockFetch(({ method }) => {
      if (method === "GET") return noRules();
      throw new Error("connection closed");
    });

    await expect(lock.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
    expect(methods()).toEqual(["GET", "PUT"]);
  });

  it("doesn't replace rules that exist", async () => {
    mockResponses([ok({ rules: apiRules })]);

    await expect(lock.create(params)).rejects.toThrow(
      "The bucket app--dev--uploads in the eu jurisdiction of the Cloudflare account acc already has lock rules.",
    );
    expect(methods()).toEqual(["GET"]);
  });

  it("fails the second of two configurations created for a bucket at once", async () => {
    let stored: object[] = [];
    mockFetch(async ({ method }) => {
      const rules = stored;
      if (method === "PUT") stored = apiRules;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return ok({ rules });
    });

    const results = await Promise.allSettled([
      lock.create(params),
      lock.create(params),
    ]);

    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(methods()).toEqual(["GET", "PUT", "GET"]);
  });

  it.each([
    ["check", () => [noSuchBucket()]],
    ["PUT", () => [noRules(), noSuchBucket()]],
  ])(
    "reports a create whose %s finds no bucket as pending without a callback context, as it wrote nothing",
    async (_, responses) => {
      mockResponses(responses());

      const error = await lock.create(params).catch((e: unknown) => e);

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
    mockResponses([noRules(), serverError()]);

    await expect(lock.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("doesn't report a create whose check got a server error as unknown", async () => {
    mockFetch(() => serverError());

    const error = await lock.create(params).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(methods()).not.toContain("PUT");
  });

  it("reads the rules, without the prefix that a rule doesn't have", async () => {
    mockResponses([ok({ rules: apiRules })]);

    // `toStrictEqual` tells an `undefined` property from an absent one.
    await expect(lock.read!(key)).resolves.toStrictEqual(params);
  });

  it.each([
    ["has no rules", noRules()],
    ["is missing", noSuchBucket()],
  ])("reads as not found when the bucket %s", async (_, response) => {
    mockResponses([response]);

    await expect(lock.read!(key)).rejects.toBeInstanceOf(ResourceNotFoundError);
  });

  it("replaces every rule on update", async () => {
    mockResponses([ok({})]);
    const next = { ...key, Rules: [Rules[1]!] };

    await lock.update!(key, next, next, {} as any);

    expect(requests()).toEqual([
      { method: "PUT", url: LOCK_URL, body: { rules: [apiRules[1]] } },
    ]);
  });

  it("reports an update that finds no bucket as pending", async () => {
    mockResponses([noSuchBucket()]);

    const error = await lock.update!(key, params, params, {} as any).catch(
      (e: unknown) => e,
    );

    expect(ResourceOperationPendingError.is(error)).toBe(true);
  });

  it("deletes the rules", async () => {
    mockResponses([ok({})]);

    await lock.delete(key, {} as any);

    expect(requests()).toEqual([
      { method: "DELETE", url: LOCK_URL, body: undefined },
    ]);
  });

  it("succeeds on delete when the bucket is gone", async () => {
    mockResponses([noSuchBucket()]);

    await expect(lock.delete(key, {} as any)).resolves.toBeUndefined();
  });
});

const rule = (parts: object = {}) => ({
  Id: "r",
  Enabled: true,
  Condition: { Type: "Indefinite" },
  ...parts,
});

describe("the params of R2BucketLockConfiguration", () => {
  const derivedRules = async (rules: unknown) => {
    const { Rules } = (await lock.deriveParams({
      id: lock.id,
      config: { Rules: rules } as any,
      deps: {
        bucket: { outputRef: (name: keyof typeof key) => key[name] },
      } as any,
    } as any)) as { Rules?: unknown };
    return Rules;
  };

  // Cloudflare returns the last two ids in either order, depending on the
  // bucket's location.
  it.each([
    ["UTF-16 code unit", ["a10", "z", "\u{1f600}", "\uffff"]],
    ["UTF-8 byte", ["a10", "z", "\uffff", "\u{1f600}"]],
  ])(
    "have the rules in the order of a read that Cloudflare orders by %s",
    async (_, ids) => {
      const inOrder = (order: string[]) =>
        order.map((Id) => rule({ Id, Prefix: `${Id}/` }));
      mockResponses([
        ok({
          rules: ids.map((id) => ({
            id,
            enabled: true,
            prefix: `${id}/`,
            condition: { type: "Indefinite" },
          })),
        }),
      ]);

      const { Rules } = (await lock.read!(key)) as { Rules: unknown };

      expect(Rules).toEqual(
        await derivedRules(inOrder(["\uffff", "z", "\u{1f600}", "a10"])),
      );
    },
  );

  it.each([
    ["2031-06-15", "2031-06-15T00:00:00.000Z"],
    ["2031-06-15T08:30Z", "2031-06-15T08:30:00.000Z"],
    ["2031-06-15T08:30:00Z", "2031-06-15T08:30:00.000Z"],
    ["2031-06-15T08:30:00.5Z", "2031-06-15T08:30:00.500Z"],
    ["2031-06-15T23:30:00-05:00", "2031-06-16T04:30:00.000Z"],
  ])("have the date %s as %s", async (date, stored) => {
    const dated = (Date: string) => rule({ Condition: { Type: "Date", Date } });

    expect(await derivedRules([dated(date)])).toEqual([dated(stored)]);
  });

  it("have invalid rules as they are, for the validator to report", async () => {
    const rules = [rule({ Condition: { Type: "Date", Date: "soon" } })];

    expect(await derivedRules(rules)).toBe(rules);
    expect(await derivedRules(undefined)).toBeUndefined();
  });
});

describe("the validator of Rules", () => {
  const isValid = (rules: unknown) => {
    const result = lock.schema.Rules.value["~standard"].validate(rules);
    return !("issues" in result && result.issues);
  };
  const aged = (MaxAgeSeconds: unknown) =>
    rule({ Condition: { Type: "Age", MaxAgeSeconds } });
  const dated = (Date: unknown) => rule({ Condition: { Type: "Date", Date } });
  const many = (count: number) =>
    Array.from({ length: count }, (_, i) =>
      rule({ Id: `r${i}`, Prefix: `${i}/` }),
    );

  it.each([
    ["1000 rules", many(1000)],
    [
      "a rule without a prefix beside an empty one",
      [rule(), rule({ Id: "s", Prefix: "" })],
    ],
    ["an id of 255 characters", [rule({ Id: "x".repeat(255) })]],
    ["the longest age", [aged(Number.MAX_SAFE_INTEGER)]],
    ["a past date", [dated("2020-01-01")]],
    ["a leap day", [dated("2032-02-29")]],
  ])("accepts %s", (_, rules) => {
    expect(isValid(rules)).toBe(true);
  });

  it.each([
    ["no rules", []],
    ["1001 rules", many(1001)],
    [
      "two rules with the same prefix",
      [rule({ Prefix: "a" }), rule({ Id: "s", Prefix: "a" })],
    ],
    [
      "two rules with the same id",
      [rule({ Prefix: "a" }), rule({ Prefix: "b" })],
    ],
    ["two rules without a prefix", [rule(), rule({ Id: "s" })]],
    ["an id with an unpaired surrogate", [rule({ Id: "a\ud800" })]],
    ["an empty id", [rule({ Id: "" })]],
    ["an id of 256 characters", [rule({ Id: "x".repeat(256) })]],
    ["an id of 256 UTF-16 code units", [rule({ Id: "\u{1f600}".repeat(128) })]],
    ["a missing id", [rule({ Id: undefined })]],
    ["a missing Enabled", [rule({ Enabled: undefined })]],
    ["an undefined prefix", [rule({ Prefix: undefined })]],
    ["an unknown property", [rule({ Bogus: 1 })]],
    ["an unknown condition", [rule({ Condition: { Type: "Bogus" } })]],
    ["an age of 0", [aged(0)]],
    ["a fraction of a second", [aged(1.5)]],
    ["an unsafe integer", [aged(2 ** 53)]],
    ["an age condition without an age", [aged(undefined)]],
    ["a date condition without a date", [dated(undefined)]],
    [
      "an age on an indefinite condition",
      [rule({ Condition: { Type: "Indefinite", MaxAgeSeconds: 5 } })],
    ],
    ["a day that doesn't exist", [dated("2030-02-30")]],
    ["a time on a day that doesn't exist", [dated("2030-02-30T08:30:00Z")]],
    ["a time without a time zone", [dated("2030-01-02T08:30:00")]],
    ["a date in words", [dated("Jan 2 2030")]],
    ["a year", [dated("2030")]],
    ["an hour that doesn't exist", [dated("2030-01-02T25:00:00Z")]],
  ])("refuses %s", (_, rules) => {
    expect(isValid(rules)).toBe(false);
  });
});
