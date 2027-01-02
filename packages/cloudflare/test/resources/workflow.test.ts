import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import * as std from "@notation/std/resources";
import { WorkerScript } from "src/resources/workers";
import { Workflow } from "src/resources/workflows";
import { calls, fail, mockFetch, ok } from "../mock-api";

const WORKFLOW_URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/workflows/app--dev--orders";

const key = { AccountId: "acc", WorkflowName: "app--dev--orders" };

const config = {
  WorkflowName: key.WorkflowName,
  ClassName: "OrderWorkflow",
  Jurisdiction: "eu" as const,
  Schedules: [{ cron: "0 9 * * MON" }, { cron: "0 6 1 * *" }],
  Limits: { steps: 100 },
  Concurrency: { limit: 5 },
  DefaultRetention: { success_retention: "12 hours" },
};

const params = {
  ...config,
  AccountId: "acc",
  ScriptName: "app--dev--api",
  ScriptVersionId: "v1",
};

const code = new std.fs.File("code", { config: { filePath: "api.mjs" } });
const script = new WorkerScript("worker:api", {
  config: { CompatibilityDate: "2026-10-12" },
  dependencies: { code },
});
const workflow = new Workflow("workflow:orders", {
  config,
  dependencies: { script },
});

const missing = () =>
  fail(404, 10200, "workflows.api.error.workflow.not_found");
const invalid = () => fail(400, 10002, "workflows.api.error.body");

const found = () =>
  ok({
    id: "b26e8508-843e-440c-b6c3-9c99b086d82a",
    name: params.WorkflowName,
    script_name: params.ScriptName,
    class_name: params.ClassName,
    jurisdiction: "eu",
    created_on: "2026-12-01T00:00:00.000Z",
    modified_on: "2026-12-01T00:00:00.000Z",
    triggered_on: null,
    instances: { queued: 0, running: 0 },
    // Cloudflare sorts the schedules.
    schedules: [
      { cron: "0 6 1 * *", next_instance: "0 6 1 * *-1798783200000" },
      { cron: "0 9 * * MON", next_instance: "0 9 * * MON-1798448400000" },
    ],
  });

/**
 * Mocks the calls of a create. The check for an existing workflow gets the
 * response `missing`, and the PUT gets the response `put`.
 */
const retention = { success_retention: 1_000, error_retention: 2_000 };

/** Answers the two calls that read the settings of a workflow's own. */
const answerSettings = (url: string, own: object = {}) => {
  if (url.endsWith("/workflows/settings")) {
    return ok({ default_retention: retention });
  }
  if (!url.endsWith("/versions")) return undefined;
  const version = {
    created_on: "2026-12-02",
    limits: { steps: 1_024 },
    concurrency: null,
    default_retention: retention,
    ...own,
  };
  const older = { ...version, created_on: "2026-12-01", limits: { steps: 5 } };
  return ok([older, version]);
};

const mockCreate = (put: () => Response) =>
  mockFetch((call) =>
    call.method === "GET" ? (answerSettings(call.url) ?? missing()) : put(),
  );

const update = () => workflow.update!(key, {} as any, params, params);

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("Workflow", () => {
  it("checks that the name is free, then creates the workflow", async () => {
    mockCreate(found);

    await workflow.create(params);

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["GET", WORKFLOW_URL],
      ["PUT", WORKFLOW_URL],
    ]);
    expect(JSON.parse(calls[1]!.body as string)).toEqual({
      script_name: "app--dev--api",
      class_name: "OrderWorkflow",
      jurisdiction: "eu",
      schedules: [{ cron: "0 9 * * MON" }, { cron: "0 6 1 * *" }],
      limits: { steps: 100 },
      concurrency: { limit: 5 },
      default_retention: { success_retention: "12 hours" },
    });
  });

  it("doesn't change a workflow that exists already", async () => {
    mockFetch(found);

    await expect(workflow.create(params)).rejects.toThrow(
      "A workflow named app--dev--orders already exists in the Cloudflare account acc. Give this workflow another name.",
    );
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });

  it("reports a create whose response was a server error as unknown", async () => {
    mockCreate(() => fail(500, 10001, "workflows.api.error.internal_server"));

    await expect(workflow.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("doesn't report the create as unknown when the check for an existing workflow fails", async () => {
    mockFetch(() => fail(502, 10001, "bad gateway"));

    const error = await workflow.create(params).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(error).toMatchObject({ status: 502, message: "bad gateway" });
    expect(calls).toHaveLength(1);
  });

  it("tries a rate-limited create again", async () => {
    mockCreate(() => fail(400, 971, "Please wait"));

    await expect(workflow.create(params)).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
  });

  it("says what to check when Cloudflare refuses the config", async () => {
    mockCreate(invalid);

    for (const call of [workflow.create(params), update()]) {
      await expect(call).rejects.toThrow(
        "Cloudflare refused the config of the workflow app--dev--orders, and didn't say which param is wrong. Check that each cron expression is one that Cloudflare accepts",
      );
    }
  });

  it("keeps the settings of a workflow's own that the config leaves out", async () => {
    const own = {
      limits: { steps: 77 },
      concurrency: { limit: 3 },
      default_retention: { ...retention, success_retention: 500 },
    };
    mockFetch(({ url }) => answerSettings(url, own) ?? found());
    const { Limits, Concurrency, DefaultRetention, ...rest } = params as any;
    const sent = async (patch: object) => {
      await workflow.update!(key, patch as any, rest, params);
      return JSON.parse(calls.at(-1)!.body as string);
    };

    expect(await sent({})).toMatchObject({
      limits: { steps: 77 },
      concurrency: { limit: 3 },
      default_retention: { success_retention: 500 },
    });
    const removed = await sent({ Concurrency: undefined });
    expect(removed).toMatchObject({ limits: { steps: 77 } });
    expect(removed).not.toHaveProperty("concurrency");
  });

  it("sends every setting in an update, without the defaults of the plan and the account", async () => {
    mockFetch(({ url }) => answerSettings(url) ?? found());

    await workflow.update!(
      key,
      {} as any,
      {
        ...key,
        ScriptName: "app--dev--api",
        ClassName: "OrderWorkflow",
      } as any,
      params,
    );

    const [put] = calls.filter((call) => call.method === "PUT");
    expect(put!.url).toBe(WORKFLOW_URL);
    expect(JSON.parse(put!.body as string)).toEqual({
      script_name: "app--dev--api",
      class_name: "OrderWorkflow",
    });
  });

  it("fails an update of a workflow that was created again in another jurisdiction", async () => {
    mockCreate(() =>
      fail(409, 10209, "workflows.api.error.workflow.jurisdiction_immutable"),
    );

    await expect(update()).rejects.toThrow(
      "The workflow app--dev--orders exists in another jurisdiction than eu, and Cloudflare can't change it.",
    );
  });

  it("reads the schedules in the order of the config, and leaves out the jurisdiction", async () => {
    mockFetch(found);

    await expect(workflow.read!(key, undefined, params)).resolves.toEqual({
      ...key,
      ScriptName: "app--dev--api",
      ClassName: "OrderWorkflow",
      Schedules: config.Schedules,
    });
  });

  it.each([
    ["another schedule", [{ cron: "0 9 * * MON" }, { cron: "0 7 1 * *" }]],
    ["fewer schedules", [{ cron: "0 9 * * MON" }]],
    ["no schedules", undefined],
  ])(
    "reads the schedules that Cloudflare has when the config has %s",
    async (_name, Schedules) => {
      mockFetch(found);

      await expect(
        workflow.read!(key, undefined, { ...params, Schedules }),
      ).resolves.toMatchObject({
        Schedules: [{ cron: "0 6 1 * *" }, { cron: "0 9 * * MON" }],
      });
    },
  );

  it("reads a missing workflow as not found, and deletes it without an error", async () => {
    mockFetch(missing);

    await expect(workflow.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
    await expect(workflow.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("doesn't take a permission error for a missing workflow", async () => {
    mockFetch(() => fail(403, 10000, "Authentication error"));

    for (const call of [workflow.read!(key), workflow.delete(key, {} as any)]) {
      await expect(call).rejects.toMatchObject({
        status: 403,
        message: "Authentication error",
      });
    }
  });

  it("deletes the workflow", async () => {
    mockFetch(() => ok({ status: "ok" }));

    await workflow.delete(key, {} as any);

    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["DELETE", WORKFLOW_URL],
    ]);
  });
});

describe("the config of a Workflow", () => {
  const declare = (changes: object) =>
    new Workflow("workflow:declared", {
      config: { ...config, ...changes },
      dependencies: { script },
    });

  it.each(["a", "Orders_1", "_a", "1-", "a".repeat(64)])(
    "accepts the name %s",
    (name) => {
      expect(() => declare({ WorkflowName: name })).not.toThrow();
    },
  );

  it.each(["", "-a", "a.b", "a b", "a".repeat(65)])(
    "rejects the name %j",
    (name) => {
      expect(() => declare({ WorkflowName: name })).toThrow(
        "A workflow name must be 1 to 64 letters",
      );
    },
  );

  it.each([1, 2_592_000_000, "1 second", "1.5 hours", "2 weeks", "1 month"])(
    "accepts the retention %j",
    (retention) => {
      const DefaultRetention = {
        success_retention: retention,
        error_retention: retention,
      };
      expect(() => declare({ DefaultRetention })).not.toThrow();
    },
  );

  // Cloudflare accepts "1 HOUR" and "10 h", and keeps the instances for 1 and
  // 10 milliseconds.
  it.each(["1 HOUR", "10 h", "1hour", " 1 hour", "tomorrow", "1 year"])(
    "rejects the retention %j",
    (error_retention) => {
      expect(() => declare({ DefaultRetention: { error_retention } })).toThrow(
        "a duration with a unit from second to month in lower case",
      );
    },
  );

  it.each([0, -1, 2_592_000_001, "0 seconds", "31 days", "5 weeks"])(
    "rejects the retention %j, which is out of range",
    (success_retention) => {
      expect(() =>
        declare({ DefaultRetention: { success_retention } }),
      ).toThrow("The most is 30 days.");
    },
  );

  it.each([
    [{ Limits: {} }],
    [{ Limits: { steps: 0 } }],
    [{ Limits: { steps: 25_001 } }],
    [{ Concurrency: { limit: 1.5 } }],
    [{ Concurrency: { limit: 50_001 } }],
    [{ DefaultRetention: { retention: 1 } }],
    [{ Jurisdiction: "xx" }],
    [{ ClassName: "" }],
  ])("rejects %j", (changes) => {
    expect(() => declare(changes)).toThrow(
      `Invalid ${Object.keys(changes)[0]}`,
    );
  });

  it.each([
    "@daily",
    "0 9 * *",
    "0 0 9 * * *",
    " 0 9 * * *",
    "0 9 * * *\t",
    "0 9 * * *\n",
    "0\n9 * * *",
    "0\r9 * * *",
    "0\u00a09 * * *",
  ])("rejects the cron expression %j", (cron) => {
    expect(() => declare({ Schedules: [{ cron }] })).toThrow(
      "A cron expression must have five fields",
    );
  });

  it.each(["0", "8", "0-5", "1,0", "SUN-0", "0/2", "0#1", "8L"])(
    "rejects the day of the week %s",
    (day) => {
      expect(() =>
        declare({ Schedules: [{ cron: `0 9 * * ${day}` }] }),
      ).toThrow("from 1 for Sunday to 7 for Saturday");
    },
  );

  it.each(["1", "07", "2-6", "1,7", "MON-FRI", "sun", "6L", "2#1", "*/2"])(
    "accepts the day of the week %s",
    (day) => {
      const Schedules = [{ cron: `0  9\t* * ${day}` }];
      expect(() => declare({ Schedules })).not.toThrow();
    },
  );

  it("rejects the same cron expression twice", () => {
    const schedule = { cron: "0 9 * * MON" };
    expect(() => declare({ Schedules: [schedule, schedule] })).toThrow(
      "Two schedules have the same cron expression.",
    );
  });
});
