import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { R2LifecycleRule } from "src/resources/r2/r2-lifecycle-rule";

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

const ok = (result: unknown = {}) =>
  Response.json({ success: true, errors: [], result });

const fail = (status: number, code: number | undefined, message = "failed") =>
  Response.json(
    { success: false, errors: [{ code, message }], result: null },
    { status },
  );

const noSuchBucket = () =>
  fail(404, 10006, "The specified bucket does not exist.");

const LIFECYCLE_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/r2/buckets/app--dev--uploads/lifecycle";

const key = {
  AccountId: "acc",
  BucketName: "app--dev--uploads",
  Jurisdiction: "default" as const,
  RuleId: "expire-logs",
};

const ruleParams = {
  Enabled: true,
  Prefix: "logs/",
  DeleteObjectsTransition: {
    Condition: { Type: "Date" as const, Date: "2031-06-15" },
  },
  StorageClassTransitions: [
    {
      Condition: { Type: "Age" as const, MaxAge: 2592000 },
      StorageClass: "InfrequentAccess" as const,
    },
  ],
};

const params = { ...key, ...ruleParams };

const apiRule = {
  id: "expire-logs",
  enabled: true,
  conditions: { prefix: "logs/" },
  deleteObjectsTransition: { condition: { type: "Date", date: "2031-06-15" } },
  storageClassTransitions: [
    {
      condition: { type: "Age", maxAge: 2592000 },
      storageClass: "InfrequentAccess",
    },
  ],
};

const defaultRule = {
  id: "Default Multipart Abort Rule",
  enabled: true,
  conditions: {},
  abortMultipartUploadsTransition: {
    condition: { type: "Age", maxAge: 604800 },
  },
};

const rule = new R2LifecycleRule("rule:expire-logs", {
  config: {
    RuleId: key.RuleId,
    Enabled: ruleParams.Enabled,
    Prefix: ruleParams.Prefix,
    DeleteObjectsTransition: ruleParams.DeleteObjectsTransition,
    StorageClassTransitions: ruleParams.StorageClassTransitions,
  },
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

describe("R2LifecycleRule", () => {
  it("adds the rule to the bucket's rules and keeps the others", async () => {
    mockResponses([ok({ rules: [defaultRule] }), ok()]);

    await rule.create(params);

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["GET", LIFECYCLE_URL],
      ["PUT", LIFECYCLE_URL],
    ]);
    expect(calls[1]!.body).toEqual({ rules: [defaultRule, apiRule] });
    expect(calls[1]!.headers["cf-r2-jurisdiction"]).toBe("default");
  });

  it("doesn't take over a rule with the same id", async () => {
    mockResponses([ok({ rules: [apiRule] })]);

    await expect(rule.create(params)).rejects.toThrow(
      'The bucket app--dev--uploads in the default jurisdiction of the Cloudflare account acc already has a lifecycle rule with the id "expire-logs".',
    );
    expect(calls).toHaveLength(1);
  });

  describe("while Cloudflare answers that a new bucket doesn't exist", () => {
    const now = new Date("2026-01-01T00:00:00Z").getTime();
    const missing =
      "The bucket app--dev--uploads in the default jurisdiction of the Cloudflare account acc doesn't exist.";
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(now);
    });
    afterEach(() => vi.useRealTimers());

    it("reports the create as pending, and the next attempt reads the rules again and adds the rule", async () => {
      mockResponses([noSuchBucket(), ok({ rules: [defaultRule] }), ok()]);

      const error = await rule.create(params).catch((e: unknown) => e);
      expect(ResourceOperationPendingError.is(error)).toBe(true);
      expect(error).toMatchObject({
        retryAfterMs: 1_000,
        callbackContext: { LagSince: now, LagTries: 1 },
      });

      vi.setSystemTime(now + 1_000);
      await rule.create(
        params,
        (error as ResourceOperationPendingError).callbackContext,
      );

      expect(calls.map((call) => call.method)).toEqual(["GET", "GET", "PUT"]);
      expect(calls[2]!.body).toEqual({ rules: [defaultRule, apiRule] });
    });

    it("reports a create whose PUT finds no bucket as pending, as the PUT wrote nothing", async () => {
      mockResponses([ok({ rules: [defaultRule] }), noSuchBucket()]);

      await expect(rule.create(params)).rejects.toBeInstanceOf(
        ResourceOperationPendingError,
      );
    });

    it("fails the create once the bucket has been missing for 20 seconds", async () => {
      mockResponses([noSuchBucket()]);
      vi.setSystemTime(now + 20_000);

      const create = rule.create(params, { LagSince: now, LagTries: 4 });

      await expect(create).rejects.toThrow(missing);
      await expect(create).rejects.not.toBeInstanceOf(
        ResourceOperationPendingError,
      );
    });

    it("reports the update as pending, and the next attempt reads the rules again and replaces the rule", async () => {
      mockResponses([
        noSuchBucket(),
        ok({ rules: [apiRule, defaultRule] }),
        ok(),
      ]);
      const update = { ...params, Enabled: false };

      const error = await rule.update!(key, {} as any, update, params).catch(
        (e: unknown) => e,
      );
      expect(ResourceOperationPendingError.is(error)).toBe(true);

      vi.setSystemTime(now + 1_000);
      await rule.update!(
        key,
        {} as any,
        update,
        params,
        (error as ResourceOperationPendingError).callbackContext,
      );

      expect(calls.map((call) => call.method)).toEqual(["GET", "GET", "PUT"]);
      expect(calls[2]!.body).toEqual({
        rules: [defaultRule, { ...apiRule, enabled: false }],
      });
    });

    it("fails the update once the bucket has been missing for 20 seconds", async () => {
      mockResponses([ok({ rules: [apiRule] }), noSuchBucket()]);
      vi.setSystemTime(now + 20_000);

      const update = rule.update!(key, {} as any, params, params, {
        LagSince: now,
        LagTries: 4,
      });

      await expect(update).rejects.toThrow(missing);
      await expect(update).rejects.not.toBeInstanceOf(
        ResourceOperationPendingError,
      );
    });
  });

  it("fails before any call for a rule without a transition", async () => {
    mockResponses([]);

    await expect(rule.create({ ...key, Enabled: true })).rejects.toThrow(
      'The lifecycle rule "expire-logs" for the bucket app--dev--uploads in the default jurisdiction of the Cloudflare account acc has no transition.',
    );
    expect(calls).toHaveLength(0);
  });

  it("reports a create whose PUT got a server error as unknown", async () => {
    mockResponses([ok({ rules: [] }), fail(500, 10001, "internal")]);

    await expect(rule.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("reads the rule, and turns a midnight UTC date back into a day", async () => {
    mockResponses([
      ok({
        rules: [
          {
            ...apiRule,
            deleteObjectsTransition: {
              condition: { type: "Date", date: "2031-06-15T00:00:00.000Z" },
            },
          },
          defaultRule,
        ],
      }),
    ]);

    await expect(rule.read!(key)).resolves.toEqual(params);
  });

  it("reads a date that isn't midnight UTC as Cloudflare returns it", async () => {
    mockResponses([
      ok({
        rules: [
          {
            ...apiRule,
            deleteObjectsTransition: {
              condition: { type: "Date", date: "2031-06-15T08:30:00.000Z" },
            },
          },
        ],
      }),
    ]);

    await expect(rule.read!(key)).resolves.toMatchObject({
      DeleteObjectsTransition: {
        Condition: { Type: "Date", Date: "2031-06-15T08:30:00.000Z" },
      },
    });
  });

  it("reads a condition without the member of its type as Cloudflare returns it", async () => {
    mockResponses([
      ok({
        rules: [
          {
            ...apiRule,
            deleteObjectsTransition: { condition: { type: "Age" } },
          },
        ],
      }),
    ]);

    await expect(rule.read!(key)).resolves.toMatchObject({
      DeleteObjectsTransition: {
        Condition: { Type: "Age", MaxAge: undefined },
      },
    });
  });

  it("reads a rule with no prefix and only an abort transition", async () => {
    mockResponses([ok({ rules: [{ ...defaultRule, id: "expire-logs" }] })]);

    await expect(rule.read!(key)).resolves.toEqual({
      ...key,
      Enabled: true,
      AbortMultipartUploadsTransition: {
        Condition: { Type: "Age", MaxAge: 604800 },
      },
    });
  });

  it.each([
    ["the rule is missing", ok({ rules: [defaultRule] })],
    ["the bucket is missing", noSuchBucket()],
  ])("reads as not found when %s", async (_, response) => {
    mockResponses([response]);

    await expect(rule.read!(key)).rejects.toBeInstanceOf(ResourceNotFoundError);
  });

  it("replaces the rule in place on update", async () => {
    mockResponses([ok({ rules: [apiRule, defaultRule] }), ok()]);

    await rule.update!(key, {} as any, { ...params, Enabled: false }, params);

    expect(calls[1]!.body).toEqual({
      rules: [defaultRule, { ...apiRule, enabled: false }],
    });
  });

  it("deletes a rule whose bucket is deleted after the read", async () => {
    mockResponses([ok({ rules: [apiRule] }), noSuchBucket()]);

    await rule.delete(key, {} as any);

    expect(calls.map((call) => call.method)).toEqual(["GET", "PUT"]);
  });

  it("removes only its rule on delete", async () => {
    mockResponses([ok({ rules: [apiRule, defaultRule] }), ok()]);

    await rule.delete(key, {} as any);

    expect(calls[1]!.body).toEqual({ rules: [defaultRule] });
  });

  it.each([
    ["the rule is gone", ok({ rules: [defaultRule] })],
    ["the bucket is gone", noSuchBucket()],
  ])("makes no PUT on delete when %s", async (_, response) => {
    mockResponses([response]);

    await rule.delete(key, {} as any);

    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });

  it.each([
    ["an empty id", { RuleId: "" }],
    ["an id of 256 characters", { RuleId: "a".repeat(256) }],
    [
      "a max age that isn't a whole number",
      { DeleteObjectsTransition: { Condition: { Type: "Age", MaxAge: 1.5 } } },
    ],
    [
      "a date with an offset",
      {
        DeleteObjectsTransition: {
          Condition: { Type: "Date", Date: "2031-06-15T10:30:00+02:00" },
        },
      },
    ],
    [
      "midnight UTC written as a time",
      {
        DeleteObjectsTransition: {
          Condition: { Type: "Date", Date: "2031-06-15T00:00:00.000Z" },
        },
      },
    ],
    [
      "a day that doesn't exist",
      {
        DeleteObjectsTransition: {
          Condition: { Type: "Date", Date: "2031-02-30" },
        },
      },
    ],
    [
      "two storage class transitions",
      {
        StorageClassTransitions: [
          ...ruleParams.StorageClassTransitions,
          {
            Condition: { Type: "Age", MaxAge: 5184000 },
            StorageClass: "InfrequentAccess",
          },
        ],
      },
    ],
  ])("refuses %s", (_, change) => {
    expect(
      () =>
        new R2LifecycleRule("rule:bad", {
          config: { ...rule.config, ...change } as any,
          dependencies: {} as any,
        }),
    ).toThrow();
  });

  it("accepts an empty prefix and an empty list of storage class transitions", () => {
    expect(
      () =>
        new R2LifecycleRule("rule:empty", {
          config: { ...rule.config, Prefix: "", StorageClassTransitions: [] },
          dependencies: {} as any,
        }),
    ).not.toThrow();
  });

  it("sends an empty prefix and reads it back as an empty string", async () => {
    mockResponses([ok({ rules: [] }), ok()]);
    await rule.create({ ...params, Prefix: "" });
    expect(calls[1]!.body.rules[0].conditions).toEqual({ prefix: "" });

    mockResponses([
      ok({ rules: [{ ...apiRule, conditions: { prefix: "" } }] }),
    ]);
    await expect(rule.read!(key)).resolves.toMatchObject({ Prefix: "" });
  });

  it("fails before any call when the only transition is an empty list", async () => {
    mockResponses([]);

    await expect(
      rule.create({ ...key, Enabled: true, StorageClassTransitions: [] }),
    ).rejects.toThrow("has no transition");
    expect(calls).toHaveLength(0);
  });

  it("accepts an id of 255 characters and a UTC time with milliseconds", () => {
    expect(
      () =>
        new R2LifecycleRule("rule:long", {
          config: {
            ...rule.config,
            RuleId: "a".repeat(255),
            DeleteObjectsTransition: {
              Condition: { Type: "Date", Date: "2031-06-15T08:30:00.000Z" },
            },
          },
          dependencies: {} as any,
        }),
    ).not.toThrow();
  });

  it.each([0, -1])("accepts a max age of %d", (maxAge) => {
    expect(
      () =>
        new R2LifecycleRule("rule:zero", {
          config: {
            ...rule.config,
            DeleteObjectsTransition: {
              Condition: { Type: "Age", MaxAge: maxAge },
            },
            AbortMultipartUploadsTransition: {
              Condition: { Type: "Age", MaxAge: maxAge },
            },
          },
          dependencies: {} as any,
        }),
    ).not.toThrow();
  });
});
