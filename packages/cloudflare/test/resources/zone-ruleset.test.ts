import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { ZoneRuleset } from "src/resources/rulesets";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys against a zone with one ruleset.

const scope = { app: "shop", stage: "dev" };
const block = {
  ref: "admin",
  action: "block",
  expression: "(ip.src eq 1.1.1.1)",
};
const office = {
  ref: "office",
  action: "log",
  expression: "(ip.src eq 2.2.2.2)",
};
const theirs = {
  ref: "theirs",
  action: "block",
  expression: '(http.host eq "s3cret")',
};
const config = {
  ZoneId: "zone",
  RulesetName: "default",
  Kind: "zone",
  Phase: "http_request_firewall_custom",
  Rules: [block],
};

let runtime: NodeDurableRuntime;
let live: any;
let executions: number;
let nextId: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  live = undefined;
  executions = 0;
  nextId = 1;
  calls.length = 0;
  mockFetch(({ method, body }) => {
    if (method === "DELETE") {
      live = undefined;
      return new Response(null, { status: 204 });
    }
    if (method === "POST" || method === "PUT") {
      const input = JSON.parse(body as string);
      const rules = input.rules.map((rule: any) => ({
        enabled: true,
        version: "1",
        last_updated: "2031-01-01T00:00:00Z",
        ...rule,
        id: rule.id ?? `rule-${nextId++}`,
      }));
      live = {
        id: "set",
        version: "1",
        description: "",
        ...live,
        ...input,
        rules,
      };
      return ok(live);
    }
    return live
      ? ok(live)
      : fail(404, 10003, "could not find entrypoint ruleset");
  });
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(
  changes: object = {},
  workflowId: "deploy" | "destroy" = "deploy",
) {
  const { resources } = await collectResourceGraph(
    () => {
      new ZoneRuleset("firewall", { config: { ...config, ...changes } as any });
    },
    { scope },
  );
  await runHoldingDeployment({
    runtime,
    resources,
    registry: createResourceRegistry([ZoneRuleset]),
    emit: () => {},
    executionId: `run-${++executions}`,
    workflowId: workflowId as "deploy",
  });
}

const writes = () => calls.filter(({ method }) => method !== "GET").length;
const refs = () => live.rules.map((rule: any) => rule.ref);

describe("create", () => {
  it("refuses a phase that has rules", async () => {
    live = { id: "set", phase: config.Phase, rules: [{ id: "1", ...theirs }] };
    await expect(run()).rejects.toThrow("with rules in the phase");
    expect(writes()).toBe(0);
  });

  it("uses an empty entry point, and keeps its description", async () => {
    live = { id: "set", phase: config.Phase, description: "Ours" };
    await run();
    expect(refs()).toEqual(["admin"]);
    expect(live.description).toBe("Ours");
  });
});

describe("update", () => {
  it("adds, reorders and removes rules, and keeps their IDs", async () => {
    await run();
    const { id } = live.rules[0];
    await run({ Rules: [office, block] });
    expect(refs()).toEqual(["office", "admin"]);
    expect(live.rules[1].id).toBe(id);
    await run({ Rules: [office] });
    expect(refs()).toEqual(["office"]);
  });

  it("does nothing if nothing changed", async () => {
    await run();
    await run();
    expect(writes()).toBe(1);
  });

  it("refuses to remove a rule that someone else added", async () => {
    await run();
    live.rules.push({ id: "9", enabled: true, ...theirs });
    await expect(run()).rejects.toThrow("Rules.theirs");
    await expect(run({ Rules: [office] })).rejects.toThrow("Rules.theirs");
    expect(refs()).toEqual(["admin", "theirs"]);
  });

  it("refuses to remove a setting that someone else added to a rule", async () => {
    await run();
    live.rules[0].ratelimit = { characteristics: ["ip.src"], period: 10 };
    await expect(run({ Rules: [block, office] })).rejects.toThrow(
      "Rules.admin.ratelimit",
    );
  });

  it.each([
    [
      "action_parameters.cache",
      {
        action: "set_cache_settings",
        action_parameters: { edge_ttl: { mode: "respect_origin" } },
      },
      {
        action_parameters: {
          edge_ttl: { mode: "respect_origin" },
          cache: false,
        },
      },
    ],
    [
      "action_parameters.overrides.enabled",
      { action: "execute", action_parameters: { id: "a".repeat(32) } },
      {
        action_parameters: {
          id: "a".repeat(32),
          overrides: { enabled: false },
        },
      },
    ],
    ["enabled", {}, { enabled: false }],
  ])(
    "refuses to remove %s if someone else set it to false",
    async (name, members, added) => {
      const rule = { ...block, ...members };
      await run({ Rules: [rule] });
      Object.assign(live.rules[0], added);
      const before = structuredClone(live);
      await expect(run({ Rules: [rule] })).rejects.toThrow(
        `Rules.admin.${name}`,
      );
      await expect(run({ Rules: [rule, office] })).rejects.toThrow(
        `Rules.admin.${name}`,
      );
      expect(live).toEqual(before);
    },
  );

  it("turns a rule on again if the code says so", async () => {
    await run();
    live.rules[0].enabled = false;
    await run({ Rules: [{ ...block, enabled: true }] });
    expect(live.rules[0].enabled).toBe(true);
  });

  it("removes a false that the code had", async () => {
    const cache = {
      ...block,
      action: "set_cache_settings",
      action_parameters: { edge_ttl: { mode: "bypass_by_default" } },
    };
    await run({
      Rules: [
        {
          ...cache,
          enabled: false,
          action_parameters: { ...cache.action_parameters, cache: false },
        },
      ],
    });
    await run({ Rules: [cache] });
    expect(live.rules[0].enabled).toBe(true);
    expect(live.rules[0].action_parameters).toEqual(cache.action_parameters);
  });

  it("keeps the description, the logging and unknown members of a rule", async () => {
    await run();
    Object.assign(live.rules[0], {
      description: "By Ana",
      logging: { enabled: true },
      new_member: 1,
    });
    live.description = "Ours";
    await run({ Rules: [{ ...block, enabled: false }] });
    expect(live.rules[0]).toMatchObject({
      enabled: false,
      description: "By Ana",
      logging: { enabled: true },
      new_member: 1,
    });
    expect(live.description).toBe("Ours");
  });

  it("removes a description that the code had", async () => {
    await run({ Description: "a", Rules: [{ ...block, description: "b" }] });
    await run();
    expect(live.description).toBe("");
    expect(live.rules[0]).not.toHaveProperty("description");
  });

  it("keeps the version of the ruleset that a rule executes", async () => {
    const execute = {
      ref: "managed",
      action: "execute",
      expression: "true",
      action_parameters: { id: "a".repeat(32) },
    };
    await run({ Rules: [execute] });
    live.rules[0].action_parameters.version = "3";
    await run({ Rules: [execute] });
    expect(writes()).toBe(1);
    await run({ Rules: [execute, block] });
    expect(live.rules[0].action_parameters.version).toBe("3");
  });
});

describe("delete", () => {
  it("deletes its own rules", async () => {
    await run();
    await run({}, "destroy");
    expect(live).toBeUndefined();
  });

  it("refuses if someone else added a rule", async () => {
    await run();
    live.rules.push({ id: "9", enabled: true, ...theirs });
    await expect(run({}, "destroy")).rejects.toThrow("didn't make: theirs");
    expect(refs()).toEqual(["admin", "theirs"]);
  });
});

it("refuses another phase", async () => {
  await run();
  await expect(run({ Phase: "http_request_origin" })).rejects.toThrow(
    "can't change the phase",
  );
  expect(refs()).toEqual(["admin"]);
});

it("refuses a fixed value of a request header before any call", async () => {
  const Rules = [
    {
      ref: "origin",
      action: "rewrite",
      expression: "true",
      action_parameters: {
        headers: { "X-Key": { operation: "set", value: "s3cret" } },
      },
    },
  ];
  await expect(
    run({ Phase: "http_request_late_transform", Rules }),
  ).rejects.toThrow("request header X-Key");
  expect(calls).toEqual([]);
});

it("hides what can be a secret in a read", async () => {
  const resource = new ZoneRuleset("r", { config: config as any });
  live = {
    id: "set",
    phase: "http_request_late_transform",
    rules: [
      {
        ...block,
        action_parameters: {
          headers: { "X-Key": { operation: "set", value: "s3cret" } },
        },
      },
      theirs,
    ],
  };
  const read = await resource.read!(
    { ZoneId: "zone", RulesetId: "set" },
    undefined,
    config as any,
  );
  expect(JSON.stringify(read)).not.toContain("s3cret");
});
