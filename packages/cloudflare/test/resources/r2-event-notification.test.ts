import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { R2EventNotification } from "src/resources/r2/r2-event-notification";
import { calls, fail, mockFetch, ok } from "../mock-api";

const QUEUE = "0123456789abcdef0123456789abcdef";
const DASHED = "01234567-89ab-cdef-0123-456789abcdef";
const LIST_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/event_notifications/r2/app--dev--uploads/configuration";
const QUEUE_URL = `${LIST_URL}/queues/${QUEUE}`;

const key = {
  AccountId: "acc",
  BucketName: "app--dev--uploads",
  Jurisdiction: "eu" as const,
  QueueId: QUEUE,
};

const images = {
  Actions: ["CopyObject" as const, "PutObject" as const],
  Prefix: "images/",
  Suffix: ".png",
  Description: "New images",
};
const deletes = { Actions: ["DeleteObject" as const] };
const params = { ...key, Rules: [images, deletes] };

const apiImages = {
  actions: ["CopyObject", "PutObject"],
  prefix: "images/",
  suffix: ".png",
  description: "New images",
};
const apiDeletes = { actions: ["DeleteObject"] };

const stored = (ruleId: string, rule: object) => ({
  prefix: "",
  suffix: "",
  ...rule,
  ruleId,
  createdAt: "2026-12-27T05:38:35.495Z",
});

const notification = new R2EventNotification("bucket:uploads:notify", {
  config: { QueueId: QUEUE, Rules: params.Rules },
  dependencies: {} as any,
});

const rules = (...list: object[]) =>
  ok({ queueId: DASHED, queueName: "jobs", rules: list });
const bucketRules = (list: object[], others: object[] = []) =>
  ok({
    bucketName: key.BucketName,
    queues: [
      { queueId: "f".repeat(32), queueName: "others", rules: others },
      { queueId: DASHED, queueName: "jobs", rules: list },
    ],
  });
const noRules = () =>
  fail(
    404,
    11015,
    "No event notification config found for bucket 'app--dev--uploads': no configurations found for bucket.",
  );
const noRulesForQueue = () =>
  fail(
    404,
    11011,
    `Event notification config not found for the bucket 'app--dev--uploads' and queue '${QUEUE}': configuration not found for bucket and queue.`,
  );
const noSuchBucket = () =>
  fail(
    400,
    10085,
    "R2 bucket 'app--dev--uploads' not found. Verify the bucket exists in your account and that the bucket_name in your configuration is correct.",
  );
const noSuchQueue = () =>
  fail(
    404,
    11000,
    `Queue '${QUEUE}' not found. Please verify it exists and try again.`,
  );
const overlappingPut = () =>
  fail(409, 11010, "Event notification config exists for the queue.");
const overlappingDelete = () =>
  fail(
    400,
    11014,
    "Invalid R2 event notification config for bucket 'app--dev--uploads': The notification configuration is invalid: Received a configuration for a new queue without a token.",
  );
const invalidRules = () =>
  fail(
    400,
    11014,
    "Invalid R2 event notification config for bucket 'app--dev--uploads': The notification configuration is invalid: Notification configuration prefix has invalid length.",
  );
const serverError = () =>
  fail(
    500,
    11019,
    `Failed to upload event notification config for bucket 'app--dev--uploads' and queue 'jobs': unknown event notification configuration status 500.`,
  );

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

const caught = (promise: Promise<unknown> | undefined) =>
  promise!.then(
    () => undefined,
    (error: unknown) => error,
  );

const update = (Rules: typeof params.Rules | [typeof images]) =>
  notification.update!(key, { ...key, Rules }, { ...key, Rules }, {} as any);

beforeEach(() => {
  calls.length = 0;
  jurisdictions = [];
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("R2EventNotification", () => {
  it.each([
    ["the bucket has none", noRules],
    ["the bucket has some for another queue", noRulesForQueue],
  ])(
    "adds the rules when %s, in the bucket's jurisdiction",
    async (_, check) => {
      mockResponses([check(), ok()]);

      await notification.create(params);

      expect(requests()).toEqual([
        { method: "GET", url: QUEUE_URL, body: undefined },
        {
          method: "PUT",
          url: QUEUE_URL,
          body: { rules: [apiImages, apiDeletes] },
        },
      ]);
      expect(jurisdictions).toEqual(["eu", "eu"]);
    },
  );

  it("doesn't add rules to rules that exist", async () => {
    mockResponses([rules(stored("1", { actions: ["PutObject"] }))]);

    await expect(notification.create(params)).rejects.toThrow(
      `The bucket app--dev--uploads in the eu jurisdiction of the Cloudflare account acc already has event notification rules for the queue ${QUEUE}.`,
    );
    expect(methods()).toEqual(["GET"]);
  });

  it("writes the rules of a bucket one call at a time", async () => {
    let active = 0;
    let most = 0;
    mockFetch(async ({ method }) => {
      most = Math.max(most, ++active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active--;
      return method === "GET" ? noRules() : ok();
    });
    const other = { ...key, QueueId: "f".repeat(32) };

    await Promise.all([
      notification.create(params),
      notification.create({ ...params, ...other }),
      update([images]),
      notification.delete(other, {} as any),
    ]);

    expect(most).toBe(1);
  });

  it("reports a create that finds no bucket as pending without a callback context, as it wrote nothing", async () => {
    mockResponses([noSuchBucket(), noSuchBucket()]);

    const error = await caught(notification.create(params));

    expect(ResourceOperationPendingError.is(error)).toBe(true);
    expect(error).toMatchObject({
      retryAfterMs: 2_000,
      callbackContext: undefined,
    });
  });

  it("fails a create at once when the queue doesn't exist", async () => {
    mockResponses([noRules(), noSuchQueue()]);

    const error = await caught(notification.create(params));

    expect(error).toMatchObject({ message: expect.stringContaining(QUEUE) });
    expect(ResourceOperationPendingError.is(error)).toBe(false);
    expect(ResourceCreationUnknownError.is(error)).toBe(false);
  });

  it.each([
    ["PUT", overlappingPut],
    ["DELETE", overlappingDelete],
  ])(
    "tries again, from the read, when the PUT overlaps with a %s from elsewhere",
    async (_, response) => {
      mockResponses([noRules(), response(), noRules(), ok()]);

      const error = await caught(notification.create(params));
      expect(ResourceOperationPendingError.is(error)).toBe(true);
      expect(error).toMatchObject({ callbackContext: undefined });
      await notification.create(params);
      expect(methods()).toEqual(["GET", "PUT", "GET", "PUT"]);

      mockResponses([bucketRules([]), response()]);
      expect(
        ResourceOperationPendingError.is(await caught(update(params.Rules))),
      ).toBe(true);
    },
  );

  it("fails a create at once when Cloudflare refuses the rules", async () => {
    mockResponses([noRules(), invalidRules()]);

    const error = await caught(notification.create(params));

    expect(error).toMatchObject({
      message: expect.stringContaining("prefix has invalid length"),
    });
    expect(ResourceOperationPendingError.is(error)).toBe(false);
  });

  it("reports a create whose PUT got a server error as unknown", async () => {
    mockResponses([noRules(), serverError()]);

    await expect(notification.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("doesn't report a create whose check got a server error as unknown", async () => {
    mockFetch(() => serverError());

    const error = await caught(notification.create(params));

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(methods()).not.toContain("PUT");
  });

  it("reads the rules in the standard form", async () => {
    mockResponses([
      rules(
        stored("1", apiDeletes),
        stored("2", { ...apiImages, actions: ["PutObject", "CopyObject"] }),
      ),
    ]);

    // `toStrictEqual` tells an `undefined` property from an absent one.
    await expect(notification.read!(key)).resolves.toStrictEqual(params);
  });

  it.each([
    // Cloudflare gives the same two answers when the queue doesn't exist.
    ["the bucket has no rules", noRules],
    ["the queue has no rules or is missing", noRulesForQueue],
    ["the bucket is missing", noSuchBucket],
    ["the list is empty", () => rules()],
  ])("reads as not found when %s", async (_, response) => {
    mockResponses([response()]);

    await expect(notification.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("deletes only the rules that changed, before it adds the new ones", async () => {
    mockResponses([
      bucketRules(
        [
          stored("old", { ...apiImages, description: "Images" }),
          stored("same", apiDeletes),
          stored("theirs", { actions: ["PutObject"], prefix: "x/" }),
        ],
        [stored("other", apiImages)],
      ),
      ok(),
      ok(),
    ]);

    await update(params.Rules);

    expect(requests()).toEqual([
      { method: "GET", url: LIST_URL, body: undefined },
      {
        method: "DELETE",
        url: QUEUE_URL,
        body: { ruleIds: ["old", "theirs"] },
      },
      { method: "PUT", url: QUEUE_URL, body: { rules: [apiImages] } },
    ]);
    expect(jurisdictions).toEqual(["eu", "eu", "eu"]);
  });

  it("only deletes when the update removes a rule", async () => {
    mockResponses([
      bucketRules([stored("1", apiImages), stored("2", apiDeletes)]),
      ok(),
    ]);

    await update([images]);

    expect(requests().slice(1)).toEqual([
      { method: "DELETE", url: QUEUE_URL, body: { ruleIds: ["2"] } },
    ]);
  });

  it("only adds when the old rules are already gone, as after an update that stopped", async () => {
    mockResponses([bucketRules([stored("2", apiDeletes)]), ok()]);

    await update(params.Rules);

    expect(requests().slice(1)).toEqual([
      { method: "PUT", url: QUEUE_URL, body: { rules: [apiImages] } },
    ]);
  });

  it("keeps the old rules when the bucket would have more than 100 rules across its queues", async () => {
    const others = (count: number) =>
      Array.from({ length: count }, (_, i) => stored(`o${i}`, apiImages));
    const old = [stored("old", { actions: ["PutObject"] })];
    mockResponses([
      bucketRules(old, others(99)),
      bucketRules(old, others(98)),
      ok(),
      ok(),
    ]);

    await expect(update(params.Rules)).rejects.toThrow(
      "The bucket app--dev--uploads would have 101 event notification rules",
    );
    expect(methods()).toEqual(["GET"]);

    await update(params.Rules);
    expect(methods()).toEqual(["GET", "GET", "DELETE", "PUT"]);
  });

  it("reports an update that finds no bucket as pending", async () => {
    mockResponses([noSuchBucket(), noSuchBucket()]);

    expect(
      ResourceOperationPendingError.is(await caught(update(params.Rules))),
    ).toBe(true);
  });

  it("deletes all rules of the queue", async () => {
    mockResponses([ok()]);

    await notification.delete(key, {} as any);

    expect(requests()).toEqual([
      { method: "DELETE", url: QUEUE_URL, body: undefined },
    ]);
  });

  it.each([
    ["bucket", noSuchBucket],
    ["queue", noSuchQueue],
  ])("succeeds on delete when the %s is gone", async (_, response) => {
    mockResponses([response()]);

    await expect(notification.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("fails a delete that got a server error", async () => {
    mockFetch(() => serverError());

    await expect(notification.delete(key, {} as any)).rejects.toThrow(
      "Failed to upload event notification config",
    );
  });
});

describe("the params of R2EventNotification", () => {
  const derived = (config: object) =>
    notification.deriveParams({
      id: notification.id,
      config,
      deps: { bucket: { outputRef: (name: keyof typeof key) => key[name] } },
    } as any) as Promise<unknown>;

  it("have the queue ID and the rules in the standard form", async () => {
    expect(
      await derived({
        QueueId: DASHED.toUpperCase(),
        Rules: [
          { ...deletes, Prefix: "", Suffix: undefined, Description: "" },
          { ...images, Actions: ["PutObject", "CopyObject"] },
        ],
      }),
    ).toStrictEqual(params);
  });

  it("have invalid values as they are, for the validators to report", async () => {
    const Rules = [{ Actions: "PutObject" }];

    expect(await derived({ QueueId: 1, Rules })).toEqual({
      ...key,
      QueueId: 1,
      Rules,
    });
  });
});

const isValid = (field: "QueueId" | "Rules", value: unknown) => {
  const result = notification.schema[field].value["~standard"].validate(value);
  return !("issues" in result && result.issues);
};

describe("the validator of QueueId", () => {
  it.each([QUEUE, DASHED, QUEUE.toUpperCase()])("accepts %s", (id) => {
    expect(isValid("QueueId", id)).toBe(true);
  });

  it.each(["jobs", QUEUE.slice(1), `${QUEUE}0`, DASHED.slice(1), ""])(
    "refuses %j",
    (id) => {
      expect(isValid("QueueId", id)).toBe(false);
    },
  );
});

describe("the validator of Rules", () => {
  const rule = (parts: object = {}) => ({ Actions: ["PutObject"], ...parts });
  const between = (Prefix: string, Suffix: string) => rule({ Prefix, Suffix });
  const many = (count: number) =>
    Array.from({ length: count }, (_, i) => rule({ Prefix: `${i}/` }));

  // Live PUTs of each list of two or more rules in these two tables got the
  // same answer from Cloudflare.
  it.each([
    ["100 rules", many(100)],
    ["a prefix of 1024 bytes", [rule({ Prefix: "é".repeat(512) })]],
    ["other prefixes", [between("a/", ".jpg"), between("b/", ".jpg")]],
    ["other suffixes", [between("a/", ".jpg"), between("a/b", ".png")]],
    ["prefixes in another case", [between("A/", ""), between("a/", "")]],
    ["a literal asterisk", [between("a*", ""), between("ab", "")]],
    ["other actions", [rule(), { Actions: ["CopyObject"] }]],
  ])("accepts %s", (_, value) => {
    expect(isValid("Rules", value)).toBe(true);
  });

  it.each([
    ["no rules", []],
    ["101 rules", many(101)],
    ["no actions", [rule({ Actions: [] })]],
    ["missing actions", [{ Prefix: "a/" }]],
    ["an action twice", [rule({ Actions: ["PutObject", "PutObject"] })]],
    ["an unknown action", [rule({ Actions: ["putobject"] })]],
    ["an unknown property", [rule({ RuleId: "1" })]],
    ["a prefix of 1025 bytes", [rule({ Prefix: "é".repeat(512) + "a" })]],
    ["a suffix of 1025 bytes", [rule({ Suffix: "a".repeat(1025) })]],
    ["a description of 1025 bytes", [rule({ Description: "a".repeat(1025) })]],
    ["an unpaired surrogate", [rule({ Prefix: "\ud800" })]],
    ["the same rule twice", [rule(), rule()]],
    ["a nested prefix", [between("a/", ".jpg"), between("a/b", ".jpg")]],
    ["a nested suffix", [between("a/", "g"), between("a/", ".jpg")]],
    [
      "only a prefix beside only a suffix",
      [between("a/", ""), between("", ".jpg")],
    ],
    [
      "a longer prefix beside a longer suffix",
      [between("abc", ""), between("a", "bc")],
    ],
    [
      "one shared action of two",
      [
        { Actions: ["PutObject", "CopyObject"], Prefix: "a/" },
        { Actions: ["DeleteObject", "CopyObject"], Prefix: "a/x" },
      ],
    ],
  ])("refuses %s", (_, value) => {
    expect(isValid("Rules", value)).toBe(false);
  });
});
