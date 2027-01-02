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

  describe("when deploy changes several rules at once", () => {
    const NEXT_URL = LIFECYCLE_URL.replace("uploads", "backups");
    type ApiRule = { id: string; enabled: boolean };

    /**
     * Answers as Cloudflare does, with one list of rules for each bucket. Each
     * answer takes a moment, so operations that run at once interleave.
     */
    function mockBuckets(lists: Record<string, ApiRule[]>) {
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
        const method = init?.method ?? "GET";
        calls.push({ method, url: String(url), headers: {}, body: undefined });
        const list = lists[String(url)]!;
        if (method === "PUT") {
          lists[String(url)] = JSON.parse(init!.body as string).rules;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
        return ok(method === "PUT" ? {} : { rules: list });
      });
      return (url: string) => lists[url]!.map(({ id }) => id).sort();
    }

    const stored = (id: string) => ({ ...apiRule, id });
    const named = (RuleId: string) => ({ ...params, RuleId });

    it("keeps the rules that the other operations on the bucket write", async () => {
      const idsOf = mockBuckets({
        [LIFECYCLE_URL]: [stored("changed"), stored("gone"), stored("gone-2")],
      });

      await Promise.all([
        rule.create(named("a")),
        rule.create(named("b")),
        rule.update!(
          { ...key, RuleId: "changed" },
          {} as any,
          named("changed"),
          params,
        ),
        rule.delete({ ...key, RuleId: "gone" }, {} as any),
        rule.delete({ ...key, RuleId: "gone-2" }, {} as any),
      ]);

      expect(idsOf(LIFECYCLE_URL)).toEqual(["a", "b", "changed"]);
    });

    it("goes on with the next operation on the bucket after one fails", async () => {
      const idsOf = mockBuckets({ [LIFECYCLE_URL]: [stored("taken")] });

      const results = await Promise.allSettled([
        rule.create(named("taken")),
        rule.create(named("a")),
      ]);

      expect(results.map(({ status }) => status)).toEqual([
        "rejected",
        "fulfilled",
      ]);
      expect(idsOf(LIFECYCLE_URL)).toEqual(["a", "taken"]);
    });

    it("doesn't wait for the operations on another bucket", async () => {
      mockBuckets({ [LIFECYCLE_URL]: [], [NEXT_URL]: [] });

      await Promise.all([
        rule.create(params),
        rule.create({ ...params, BucketName: "app--dev--backups" }),
      ]);

      expect(calls.map(({ method }) => method)).toEqual([
        "GET",
        "GET",
        "PUT",
        "PUT",
      ]);
    });
  });

  it("doesn't take over a rule with the same id", async () => {
    mockResponses([ok({ rules: [apiRule] })]);

    await expect(rule.create(params)).rejects.toThrow(
      'The bucket app--dev--uploads in the default jurisdiction of the Cloudflare account acc already has a lifecycle rule with the id "expire-logs".',
    );
    expect(calls).toHaveLength(1);
  });

  describe("while Cloudflare answers that a new bucket doesn't exist", () => {
    const lag = {
      message:
        "Cloudflare answers that the bucket app--dev--uploads doesn't exist, which it can for a few seconds after the bucket's create.",
      retryAfterMs: 2_000,
      callbackContext: undefined,
    };

    it("reports the create as pending without a callback context, and the next attempt reads the rules again and adds the rule", async () => {
      mockResponses([noSuchBucket(), ok({ rules: [defaultRule] }), ok()]);

      const error = await rule.create(params).catch((e: unknown) => e);
      expect(ResourceOperationPendingError.is(error)).toBe(true);
      expect(error).toMatchObject(lag);

      await rule.create(params);

      expect(calls.map((call) => call.method)).toEqual(["GET", "GET", "PUT"]);
      expect(calls[2]!.body).toEqual({ rules: [defaultRule, apiRule] });
    });

    it("reports a create whose PUT finds no bucket as pending without a callback context, as the PUT wrote nothing", async () => {
      mockResponses([ok({ rules: [defaultRule] }), noSuchBucket()]);

      const error = await rule.create(params).catch((e: unknown) => e);
      expect(ResourceOperationPendingError.is(error)).toBe(true);
      expect(error).toMatchObject(lag);
    });

    it("reports the update as pending without a callback context, and the next attempt reads the rules again and replaces the rule", async () => {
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
      expect(error).toMatchObject(lag);

      await rule.update!(key, {} as any, update, params);

      expect(calls.map((call) => call.method)).toEqual(["GET", "GET", "PUT"]);
      expect(calls[2]!.body).toEqual({
        rules: [defaultRule, { ...apiRule, enabled: false }],
      });
    });

    it("reports an update whose PUT finds no bucket as pending without a callback context", async () => {
      mockResponses([ok({ rules: [apiRule] }), noSuchBucket()]);

      const error = await rule.update!(key, {} as any, params, params).catch(
        (e: unknown) => e,
      );
      expect(ResourceOperationPendingError.is(error)).toBe(true);
      expect(error).toMatchObject(lag);
    });
  });

  it("fails before any call for a rule without a transition", async () => {
    mockResponses([]);

    await expect(rule.create({ ...key, Enabled: true })).rejects.toThrow(
      'The lifecycle rule "expire-logs" for the bucket app--dev--uploads in the default jurisdiction of the Cloudflare account acc has no transition.',
    );
    expect(calls).toHaveLength(0);
  });

  it("keeps a rule added while a lifecycle PUT was throttled", async () => {
    const limited = fail(429, 971);
    limited.headers.set("retry-after", "0");
    mockResponses([
      ok({ rules: [] }),
      limited,
      ok({ rules: [defaultRule] }),
      ok(),
    ]);

    await expect(rule.create(params)).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
    await rule.create(params);
    expect(calls.map(({ method }) => method)).toEqual([
      "GET",
      "PUT",
      "GET",
      "PUT",
    ]);
    expect(calls[3]!.body.rules).toEqual([defaultRule, apiRule]);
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

  it("sends back what the config leaves out, unless the config has removed it", async () => {
    const Enabled = false;
    const own = { ...apiRule, conditions: { prefix: "tmp/" } };
    const { Prefix: _, ...rest } = params as typeof params & {
      Prefix?: string;
    };
    for (const [patch, conditions] of [
      [{}, own.conditions],
      [{ Prefix: undefined }, {}],
    ]) {
      mockResponses([ok({ rules: [own] }), ok()]);
      await rule.update!(key, patch as any, { ...rest, Enabled }, params);
      expect(calls.at(-1)!.body).toEqual({
        rules: [{ ...own, enabled: false, conditions }],
      });
    }
  });

  it("keeps a prefix that the config never had after an update that failed", async () => {
    const own = { ...apiRule, conditions: { prefix: "tmp/" } };
    const { Prefix: _, ...rest } = params as typeof params & {
      Prefix?: string;
    };
    mockResponses([ok({ rules: [own] }), ok()]);
    await rule.update!(key, { Prefix: undefined } as any, rest, rest as any);
    expect(calls.at(-1)!.body).toEqual({ rules: [own] });
  });

  it("doesn't apply a transition that the config leaves out to another prefix", async () => {
    const transition = { condition: { type: "Age" as const, maxAge: 60 } };
    const own = { ...apiRule, abortMultipartUploadsTransition: transition };
    const { AbortMultipartUploadsTransition: _, ...rest } = params as any;
    mockResponses([ok({ rules: [own] })]);
    await expect(
      rule.update!(
        key,
        { Prefix: "b/" } as any,
        { ...rest, Prefix: "b/" },
        rest,
      ),
    ).rejects.toThrow("leaves out: AbortMultipartUploadsTransition");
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
      "a negative max age of a delete",
      { DeleteObjectsTransition: { Condition: { Type: "Age", MaxAge: -1 } } },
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

  it("accepts a max age of 0", () => {
    expect(
      () =>
        new R2LifecycleRule("rule:zero", {
          config: {
            ...rule.config,
            DeleteObjectsTransition: {
              Condition: { Type: "Age", MaxAge: 0 },
            },
            AbortMultipartUploadsTransition: {
              Condition: { Type: "Age", MaxAge: 0 },
            },
          },
          dependencies: {} as any,
        }),
    ).not.toThrow();
  });
});
