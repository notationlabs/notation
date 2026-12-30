import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { WorkflowsScriptTriggers } from "src/resources/workflows";
import { calls, fail, mockFetch, ok } from "../mock-api";

const URL =
  "https://api.cloudflare.com/client/v4/accounts/acc/triggers/app--dev--api";

const key = { AccountId: "acc", ScriptName: "app--dev--api" };

const target = (WorkflowName: string) => ({
  ScriptName: key.ScriptName,
  WorkflowName,
});
const pushed = {
  Type: "cf.artifacts.repo.pushed",
  Filter: { repo_name: "api", namespace: "shop" },
  Targets: [target("test"), target("build")],
};
const created = {
  Type: "cf.artifacts.repo.created",
  Targets: [target("build")],
};
const params = { ...key, Triggers: [pushed, created] };

const apiTarget = (workflow_name: string) => ({
  type: "workflow",
  script_name: key.ScriptName,
  workflow_name,
});
// In Cloudflare's order.
const stored = [
  {
    type: "cf.artifacts.repo.created",
    filter: {},
    targets: [apiTarget("build")],
  },
  {
    type: "cf.artifacts.repo.pushed",
    filter: { namespace: "shop", repo_name: "api" },
    targets: [apiTarget("build"), apiTarget("test")],
  },
];

const triggers = new WorkflowsScriptTriggers("triggers:api", {
  config: { Triggers: params.Triggers },
  dependencies: {} as any,
});

const list = (...items: object[]) =>
  ok({ script_name: key.ScriptName, triggers: items });
const invalid = () => fail(400, 10002, "workflows.api.error.body");
const noWorkflow = () =>
  fail(404, 10200, "workflows.api.error.workflow.not_found");

const mockResponses = (...responses: Response[]) =>
  mockFetch(() => responses.shift()!);

const methods = () => calls.map((call) => call.method);

const update = () => triggers.update!(key, params, params, {} as any);
const read = async (Triggers: (typeof pushed | typeof created)[]) =>
  (await triggers.read!(key, undefined, { ...key, Triggers })) as typeof params;

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("WorkflowsScriptTriggers", () => {
  it("checks that the Worker has no triggers, then sets them", async () => {
    mockResponses(list(), list(...stored));

    await triggers.create(params);

    expect(calls.map(({ method, url }) => [method, url])).toEqual([
      ["GET", URL],
      ["PUT", URL],
    ]);
    expect(JSON.parse(calls[1]!.body as string)).toEqual([
      {
        type: "cf.artifacts.repo.pushed",
        filter: { repo_name: "api", namespace: "shop" },
        targets: [apiTarget("test"), apiTarget("build")],
      },
      {
        type: "cf.artifacts.repo.created",
        filter: {},
        targets: [apiTarget("build")],
      },
    ]);
  });

  it("refuses to replace triggers that exist", async () => {
    mockResponses(list(stored[0]!));

    await expect(triggers.create(params)).rejects.toThrow(
      "already has event triggers",
    );
    expect(methods()).toEqual(["GET"]);
  });

  it("creates one of two resources for the same Worker", async () => {
    let current: object[] = [];
    mockFetch(({ method }) => {
      if (method === "PUT") current = stored;
      return list(...current);
    });

    const results = await Promise.allSettled([
      triggers.create(params),
      triggers.create(params),
    ]);

    expect(results.map(({ status }) => status)).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(methods()).toEqual(["GET", "PUT", "GET"]);
  });

  it("reports an unknown outcome when the PUT may have set the triggers", async () => {
    mockResponses(
      list(),
      fail(500, 10001, "workflows.api.error.internal_server"),
    );

    await expect(triggers.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("tries again after a rate limit that Cloudflare reports in the body", async () => {
    mockResponses(fail(400, 971, "Please wait and consider throttling"));

    await expect(update()).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
  });

  it.each([
    ["a trigger that is wrong", invalid, "didn't say which one is wrong"],
    ["a missing workflow", noWorkflow, "a target's workflow doesn't exist"],
  ])("explains that Cloudflare refused %s", async (_, refusal, message) => {
    mockResponses(list(), refusal());
    await expect(triggers.create(params)).rejects.toThrow(message);

    mockResponses(refusal());
    await expect(update()).rejects.toThrow(message);
  });

  it("reads the config when Cloudflare has the same triggers in another form", async () => {
    // Cloudflare joins triggers with the same type and filter.
    const split = [
      { ...pushed, Targets: [target("build")] },
      created,
      { ...pushed, Targets: [target("test"), target("build")] },
    ];
    mockResponses(list(...stored), list(...stored));

    expect(await read(params.Triggers)).toEqual(params);
    expect((await read(split)).Triggers).toEqual(split);
  });

  it("reads what Cloudflare has when it differs from the config", async () => {
    const other = { ...stored[0], filter: { repo_name: "theirs" } };
    mockResponses(list(other), list(...stored));

    expect((await read([created])).Triggers).toEqual([
      { ...created, Filter: { repo_name: "theirs" } },
    ]);
    expect((await read([created])).Triggers).toHaveLength(2);
  });

  it("isn't found when the list is empty", async () => {
    mockResponses(list());

    await expect(read(params.Triggers)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("deletes the triggers, also when there are none", async () => {
    mockResponses(ok({ deleted: 0 }));

    await triggers.delete(key, {} as any);

    expect(calls).toMatchObject([{ method: "DELETE", url: URL }]);
  });

  const valid = (Triggers: unknown) =>
    !(
      (triggers.schema.Triggers.value as any)["~standard"].validate(
        Triggers,
      ) as { issues?: unknown }
    ).issues;

  it("accepts each kind of filter value", () => {
    const Filter = { a: "x".repeat(1024), b: 1.5, c: false };
    expect(valid([{ ...created, Filter }])).toBe(true);
  });

  const withFilters = (count: number, Type = created.Type) =>
    Array.from({ length: count }, (_, i) => ({
      ...created,
      Type,
      Filter: { namespace: "shop", repo_name: `api-${i}` },
    }));

  it("counts the triggers with the same type and filter once", () => {
    const five = withFilters(5);
    const joined = {
      ...five[0]!,
      Filter: { repo_name: "api-0", namespace: "shop" },
    };
    const other = withFilters(5, pushed.Type);
    expect(valid([...five, joined, ...other])).toBe(true);
  });

  it("doesn't limit the filters of an event type that it doesn't know", () => {
    expect(valid(withFilters(6, "cf.other.event"))).toBe(true);
  });

  it.each([
    ["no triggers", []],
    ["more than 100 triggers", Array(101).fill(created)],
    ["an empty type", [{ ...created, Type: "" }]],
    ["no targets", [{ ...created, Targets: [] }]],
    [
      "more than 100 targets",
      [{ ...created, Targets: Array(101).fill(target("a")) }],
    ],
    ["a filter value that is a list", [{ ...created, Filter: { a: ["b"] } }]],
    [
      "a filter value that is too long",
      [{ ...created, Filter: { a: "x".repeat(1025) } }],
    ],
    ["an unknown property", [{ ...created, Name: "a" }]],
    ["more than 5 filters for a repository event", withFilters(6)],
    [
      "a namespace that is a number",
      [{ ...created, Filter: { namespace: 1 } }],
    ],
    [
      "a repository name that is a boolean",
      [{ ...created, Filter: { repo_name: true } }],
    ],
  ])("refuses %s", (_, Triggers) => {
    expect(valid(Triggers)).toBe(false);
  });
});
