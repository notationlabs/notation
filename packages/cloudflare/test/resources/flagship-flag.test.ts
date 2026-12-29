import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import {
  FlagshipApp,
  FlagshipFlag,
  type FlagCondition,
  type FlagRule,
} from "src/resources/flagship";
import { KVNamespace } from "src/resources/kv";
import { calls, mockFetch, ok } from "../mock-api";

const FLAGS_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/flagship/apps/a1/flags";
const FLAG_URL = `${FLAGS_URL}/new-checkout`;

const key = { AccountId: "acc", AppId: "a1", Key: "new-checkout" };
const config = {
  Key: "new-checkout",
  Enabled: true,
  Variations: { on: true, off: false },
  DefaultVariation: "off",
};
const params = { ...key, ...config };

const staff: FlagRule = {
  priority: 1,
  conditions: [
    { attribute: "email", operator: "ends_with", value: "@example.com" },
  ],
  serve_variation: "on",
};

const app = new FlagshipApp("app:shop", { config: { AppName: "shop" } });

const flagWith = (changes: object = {}) =>
  new FlagshipFlag("flag:new-checkout", {
    config: { ...config, ...changes },
    dependencies: { app },
  });
const flag = flagWith();

/** What Cloudflare returns for a flag that was created with `config` alone. */
const stored = {
  key: "new-checkout",
  type: "boolean",
  enabled: true,
  variations: { on: true, off: false },
  default_variation: "off",
  rules: [],
  description: null,
  public: false,
  updated_at: "2026-12-29T19:51:47.682Z",
  updated_by: "unknown",
};

/** An error of Flagship, which has no code. */
const flagshipError = (status: number, message: string) =>
  Response.json(
    { success: false, errors: [{ message }], result: null },
    { status },
  );
const missing = () => flagshipError(404, "Flag not found");
const missingApp = () => flagshipError(404, "App not found");

/** Answers the check for an existing flag with 404, and the create with `created`. */
const mockCreate = (created: () => Response) =>
  mockFetch(({ method }) => (method === "GET" ? missing() : created()));

const bodyOf = (index: number) => JSON.parse(calls[index]!.body as string);
const requests = () => calls.map(({ method, url }) => [method, url]);

/** The messages with which the schema refuses `value`. */
async function issuesOf(
  param: keyof typeof flag.schema,
  value: unknown,
): Promise<string[]> {
  const { issues = [] } = await (flag.schema[param].value as any)[
    "~standard"
  ].validate(value);
  return issues.map(({ message }: { message: string }) => message);
}

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("create", () => {
  it("checks that the key is free, then creates the flag", async () => {
    mockCreate(() => ok(stored));

    await flag.create(params);

    expect(requests()).toEqual([
      ["GET", FLAG_URL],
      ["POST", FLAGS_URL],
    ]);
    expect(bodyOf(1)).toEqual({
      key: "new-checkout",
      enabled: true,
      variations: { on: true, off: false },
      default_variation: "off",
      rules: [],
      public: false,
    });
  });

  it("sends each param", async () => {
    mockCreate(() => ok(stored));

    await flag.create({
      ...params,
      Rules: [staff],
      Description: "The new checkout",
      Metadata: { owner: "payments" },
      Public: true,
    });

    expect(bodyOf(1)).toMatchObject({
      rules: [staff],
      description: "The new checkout",
      metadata: { owner: "payments" },
      public: true,
    });
  });

  it("fails when the app has a flag with the key, and changes nothing", async () => {
    mockFetch(() => ok(stored));

    await expect(flag.create(params)).rejects.toThrow(
      "The Flagship app a1 already has a flag with the key new-checkout.",
    );
    expect(requests()).toEqual([["GET", FLAG_URL]]);
  });

  it("doesn't let deploy take over a flag that was created after the check", async () => {
    mockCreate(() => flagshipError(409, "Flag already exists"));

    const error = await flag.create(params).catch((error) => error);
    expect(error.name).toBe("Error");
    expect(error.message).toContain("already has a flag with the key");
  });

  it("doesn't know the outcome when no answer arrives", async () => {
    mockCreate(() => {
      throw new TypeError("lost response");
    });

    await expect(flag.create(params)).rejects.toSatisfy(
      ResourceCreationUnknownError.is,
    );
  });

  it("reports an app that doesn't exist", async () => {
    mockFetch(missingApp);

    await expect(flag.create(params)).rejects.toThrow("App not found");
  });

  it("tries again after a rate limit", async () => {
    mockCreate(() =>
      Response.json(
        {
          success: false,
          errors: [{ message: "Rate limit exceeded. Retry again." }],
        },
        // The client would wait before it sends the call again.
        { status: 429, headers: { "retry-after": "0" } },
      ),
    );

    await expect(flag.create(params)).rejects.toSatisfy(
      ResourceOperationPendingError.is,
    );
  });
});

describe("read", () => {
  it("returns the defaults of what the flag leaves unset", async () => {
    mockFetch(() => ok(stored));

    expect(await flag.read(key)).toEqual({
      ...params,
      Rules: [],
      Description: "",
      Metadata: {},
      Public: false,
    });
    expect(requests()).toEqual([["GET", FLAG_URL]]);
  });

  it.each([
    ["flag", missing],
    ["app", missingApp],
  ])("reports a missing %s", async (_, answer) => {
    mockFetch(answer);

    await expect(flag.read(key)).rejects.toSatisfy(ResourceNotFoundError.is);
  });

  it("doesn't report a flag as missing when the token can't read it", async () => {
    mockFetch(() => flagshipError(403, "Forbidden"));

    const error = await flag.read(key).catch((error) => error);
    expect(error.message).toContain("Forbidden");
    expect(ResourceNotFoundError.is(error)).toBe(false);
  });
});

it("updates the whole flag, and clears what the config leaves out", async () => {
  mockFetch(() => ok(stored));
  const desired = { ...params, Enabled: false };

  await flag.update!(key, desired, desired, {} as never);

  expect(requests()).toEqual([["PUT", FLAG_URL]]);
  // Cloudflare clears the description and the metadata, which aren't here.
  expect(bodyOf(0)).toEqual({
    key: "new-checkout",
    enabled: false,
    variations: { on: true, off: false },
    default_variation: "off",
    rules: [],
    public: false,
  });
});

describe("delete", () => {
  it("deletes the flag", async () => {
    mockFetch(() => ok({ key: "new-checkout" }));

    await flag.delete!(key, {} as never);
    expect(requests()).toEqual([["DELETE", FLAG_URL]]);
  });

  it.each([
    ["flag", missing],
    ["app", missingApp],
  ])("accepts that the %s is already gone", async (_, answer) => {
    mockFetch(answer);

    await expect(flag.delete!(key, {} as never)).resolves.toBeUndefined();
  });

  it("reports any other error", async () => {
    mockFetch(() => flagshipError(403, "Forbidden"));

    await expect(flag.delete!(key, {} as never)).rejects.toThrow("Forbidden");
  });
});

describe("the params", () => {
  const paramsOf = (changes: object) => flagWith(changes).planParams();

  it("have case_sensitive in each comparison, as a read returns them", async () => {
    const comparison = { attribute: "plan", operator: "equals", value: "pro" };
    const loose = { ...comparison, case_sensitive: false };
    const { Rules } = await paramsOf({
      Rules: [
        {
          ...staff,
          conditions: [
            comparison,
            {
              logical_operator: "OR",
              clauses: [
                loose,
                { logical_operator: "AND", clauses: [comparison] },
              ],
            },
          ],
        },
      ],
    });

    const strict = { ...comparison, case_sensitive: true };
    expect((Rules as FlagRule[])[0]!.conditions).toEqual([
      strict,
      {
        logical_operator: "OR",
        clauses: [loose, { logical_operator: "AND", clauses: [strict] }],
      },
    ]);
  });

  it("need a default variation that exists", async () => {
    await expect(paramsOf({ DefaultVariation: "of" })).rejects.toThrow(
      'The Flagship flag new-checkout has the DefaultVariation "of", which isn\'t one of its Variations: on, off.',
    );
  });

  it("need rules that serve a variation that exists", async () => {
    await expect(
      paramsOf({
        Rules: [staff, { ...staff, priority: 2, serve_variation: "beta" }],
      }),
    ).rejects.toThrow(
      'a rule with priority 2 and the serve_variation "beta", which isn\'t one of its Variations: on, off.',
    );
  });

  it("stay known when a variation has an output that isn't known yet", async () => {
    const namespace = new KVNamespace("kv", { config: { Title: "kv" } });
    const planned = await paramsOf({
      Variations: { a: namespace.outputRef("NamespaceId"), off: "" },
      Rules: [{ ...staff, serve_variation: "a" }],
    });

    expect(planned).toMatchObject({
      Key: "new-checkout",
      Rules: [{ conditions: [{ case_sensitive: true }] }],
    });
  });
});

describe("a key", () => {
  it.each(["a", "_", "-", "New_checkout-2", "a".repeat(64), "constructor"])(
    "can be %j",
    async (value) => expect(await issuesOf("Key", value)).toEqual([]),
  );

  it.each([
    "",
    "a".repeat(65),
    "new.checkout",
    "é",
    "a ",
    "a\n",
    "__proto__",
    "a__PROTO__b",
  ])("can't be %j", async (value) =>
    expect(await issuesOf("Key", value)).toHaveLength(1),
  );
});

describe("variations", () => {
  const issues = (value: unknown) => issuesOf("Variations", value);
  const named = (name: string) => Object.fromEntries([[name, 1]]);

  it.each<object>([
    { on: true },
    { a: "", b: " b\n" },
    { a: 0.1, b: -5 },
    { a: {}, b: [], c: { list: [null, { deep: "é" }] } },
    { constructor: 1, ["a".repeat(64)]: 2 },
    { large: "x".repeat(10_238) },
  ])("can be of one type %#", async (value) => {
    expect(await issues(value)).toEqual([]);
  });

  it.each([
    [{}, "at least one variation"],
    [[true], "must be an object"],
    [{ a: true, b: "true" }, "must have the same type"],
    [{ a: null }, "The variation a can't be null."],
    [{ a: NaN }, "The variation a isn't valid."],
    [{ a: { b: undefined } }, "The variation a isn't valid."],
    [{ a: new Date(0) }, "The variation a isn't valid."],
    [{ large: "x".repeat(10_239) }, "more than 10,240 bytes"],
    [{ large: "é".repeat(5_120) }, "more than 10,240 bytes"],
    [named(""), 'The variation name "" isn\'t valid.'],
    [named("a b"), 'The variation name "a b" isn\'t valid.'],
    [named("a".repeat(65)), "isn't valid"],
    [named("__proto__"), 'The variation name "__proto__" isn\'t valid.'],
  ])("can't be %j", async (value, message) => {
    expect(await issues(value)).toEqual([expect.stringContaining(message)]);
  });
});

describe("rules", () => {
  const issues = (...rules: unknown[]) => issuesOf("Rules", rules);
  const withCondition = (condition: unknown) =>
    issues({ ...staff, conditions: [condition] });
  const comparison = { attribute: "plan", operator: "equals", value: "pro" };
  const nested = (depth: number): FlagCondition =>
    depth === 0
      ? (comparison as FlagCondition)
      : { logical_operator: "AND", clauses: [nested(depth - 1)] };

  it("can be in any order", async () => {
    const all = { priority: 9, conditions: [], serve_variation: "off" };
    expect(await issues(all, { ...staff, priority: 5 }, staff)).toEqual([]);
    expect(await issues(all, { ...all, priority: 10 })).toEqual([]);
    expect(await issues()).toEqual([]);
  });

  it.each([
    comparison,
    { ...comparison, value: "" },
    { ...comparison, value: "é".repeat(256) },
    { ...comparison, value: false, case_sensitive: false },
    { ...comparison, attribute: "😀".repeat(64) },
    { ...comparison, attribute: "a.b.c.d.e.f" },
    { ...comparison, operator: "in", value: ["a", 1, true, "x".repeat(257)] },
    {
      ...comparison,
      operator: "greater_than",
      value: 1.5,
      case_sensitive: true,
    },
    { ...comparison, operator: "less_than", value: "2026-01-31" },
    { ...comparison, operator: "less_than", value: "2026-01-31T09:00:00Z" },
    {
      ...comparison,
      operator: "less_than",
      value: "2026-01-31T09:00:00.5+02:00",
    },
    { ...comparison, operator: "contains", value: "a" },
    nested(5),
  ])("can have the condition %j", async (condition) => {
    expect(await withCondition(condition)).toEqual([]);
  });

  it.each([
    [{ ...comparison, attribute: "" }, "An attribute can't be empty."],
    [{ ...comparison, attribute: "😀".repeat(65) }, "at most 64 characters"],
    [{ ...comparison, attribute: " plan" }, "start or end with whitespace"],
    [{ ...comparison, value: "x".repeat(257) }, "at most 256 characters"],
    [{ ...comparison, value: null }, ""],
    [{ ...comparison, value: ["pro"] }, ""],
    [{ ...comparison, operator: "is" }, "A condition needs an operator"],
    [{ ...comparison, operator: "in" }, ""],
    [{ ...comparison, operator: "not_in", value: [] }, "at least one value"],

    [
      { ...comparison, operator: "greater_than", value: true },
      "numbers and dates",
    ],
    [
      { ...comparison, operator: "less_than", value: 1, case_sensitive: false },
      "can't have case_sensitive: false",
    ],
    [{ ...comparison, case_sensitve: false }, ""],
    [{ ...comparison, case_sensitive: undefined }, ""],
    [{ ...comparison, logical_operator: "AND", clauses: [comparison] }, ""],
    [{ logical_operator: "NOT", clauses: [comparison] }, ""],
    [{ logical_operator: "AND", clauses: [] }, "at least one clause"],
    [
      { logical_operator: "AND", clauses: [{ ...comparison, attribute: "" }] },
      "An attribute can't be empty.",
    ],
    [nested(6), "at most five deep"],
    [{}, "A condition needs an operator"],
  ])("can't have the condition %j", async (condition, message) => {
    const found = await withCondition(condition);
    expect(found.length).toBeGreaterThan(0);
    expect(found.join(" ")).toContain(message);
  });

  it.each([0, 0.07, 0.29, 1.15, 33.33, 99.99, 100, 0.07 * 100, 0.1 + 0.2])(
    "can have the percentage %d",
    async (percentage) => {
      expect(await issues({ ...staff, rollout: { percentage } })).toEqual([]);
    },
  );

  it.each([
    [{ rollout: { percentage: -1 } }, "from 0 to 100"],
    [{ rollout: { percentage: 100.01 } }, "from 0 to 100"],
    [{ rollout: { percentage: 33.333 } }, "at most two decimals"],
    [{ rollout: {} }, ""],
    [{ rollout: { percentage: 1, attribute: "id " } }, "whitespace"],
    [{ rollout: { percentage: 1, attribute: "a.b.c.d.e.f" } }, "five parts"],
    [{ priority: 0 }, "at least 1"],
    [{ priority: 1.5 }, "a whole number"],
    [{ priority: 2 ** 53 }, "a whole number"],
    [{ name: "staff" }, ""],
  ])("can't have %j", async (change, message) => {
    const found = await issues({ ...staff, ...change });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(message);
  });

  it("can't share a priority", async () => {
    expect(await issues(staff, staff)).toEqual([
      "Two rules of a flag can't have the same priority.",
    ]);
  });

  it("can't come after a rule that matches every context", async () => {
    const all = { priority: 1, conditions: [], serve_variation: "off" };
    expect(await issues({ ...staff, priority: 2 }, all)).toEqual([
      expect.stringContaining("needs a higher priority number"),
    ]);
  });
});

describe("the description and the metadata", () => {
  const metadataOf = (bytes: number) => ({
    a: "é".repeat(500),
    b: "x".repeat(bytes - 1015),
  });

  it.each([
    ["Description", "😀".repeat(512)],
    ["Description", ""],
    ["Metadata", {}],
    [
      "Metadata",
      { a: " ", b: 1.5, c: true, toString: "x", ["😀".repeat(64)]: 1 },
    ],
    ["Metadata", metadataOf(2048)],
    [
      "Metadata",
      Object.fromEntries(Array.from({ length: 32 }, (_, i) => [i, i])),
    ],
  ] as const)("%s can be %j", async (param, value) => {
    expect(await issuesOf(param, value)).toEqual([]);
  });

  it.each([
    ["Description", "x".repeat(513), "at most 512 characters"],
    ["Description", "😀".slice(0, 1), "half of an emoji"],
    ["Metadata", metadataOf(2049), "at most 2,048 bytes"],
    ["Metadata", { a: null }, "The metadata value a must be"],
    ["Metadata", { a: [1] }, "The metadata value a must be"],
    ["Metadata", { "": 1 }, "1 to 64 characters"],
    ["Metadata", { ["a".repeat(65)]: 1 }, "1 to 64 characters"],
    ["Metadata", { constructor: 1 }, "refuses the metadata key constructor"],
    ["Metadata", Object.fromEntries([["__proto__", 1]]), "key __proto__"],
    [
      "Metadata",
      Object.fromEntries(Array.from({ length: 33 }, (_, i) => [i, i])),
      "at most 32 entries",
    ],
  ] as const)("%s can't be %j", async (param, value, message) => {
    expect(await issuesOf(param, value)).toEqual([
      expect.stringContaining(message),
    ]);
  });
});
