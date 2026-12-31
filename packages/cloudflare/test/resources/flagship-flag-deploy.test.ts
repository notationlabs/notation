import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createPlan, createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { FlagshipApp, FlagshipFlag } from "src/resources/flagship";
import { runLifecycle } from "../../../core/test/resource-lifecycle";
import { calls, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over,
// update or replace a flag outside the resource's operations.

const scope = { app: "shop", stage: "dev" };
const APP_RESOURCE = "cloudflare:flagship-app:app:shop";
const registry = createResourceRegistry([FlagshipApp, FlagshipFlag]);

type Flag = { key: string; enabled: boolean; [field: string]: unknown };

let runtime: NodeDurableRuntime;
/** The flags of each app of the fake account, by the app's ID. */
let apps: Map<string, Map<string, Flag>>;
let nextApp: number;
let loseCreateReply: boolean;
let executions: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  apps = new Map();
  nextApp = 1;
  const names = new Map<string, string>();
  loseCreateReply = false;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) => {
    const [appId, flagsPath, key] = url
      .split("/flagship/apps")[1]!
      .split("/")
      .slice(1);
    const json = body ? JSON.parse(body as string) : undefined;
    if (!appId) {
      const id = `app-${nextApp++}`;
      apps.set(id, new Map());
      names.set(id, json.name);
      return ok({ id, ...json });
    }
    const flags = apps.get(appId);
    if (!flags) return refuse(404, "App not found");
    if (flagsPath) return answerFlag(flags, method, key, json);
    if (method === "DELETE") apps.delete(appId);
    return ok({ id: appId, name: names.get(appId) });
  });
});

/** An error of Flagship, which has no code. */
const refuse = (status: number, message: string) =>
  Response.json({ success: false, errors: [{ message }] }, { status });

function answerFlag(
  flags: Map<string, Flag>,
  method: string,
  key: string | undefined,
  json: any,
) {
  if (method === "POST") {
    if (flags.has(json.key)) return refuse(409, "Flag already exists");
    flags.set(json.key, stored(json));
    if (loseCreateReply) {
      loseCreateReply = false;
      throw new TypeError("lost response");
    }
    return ok(flags.get(json.key));
  }
  const flag = flags.get(key!);
  if (!flag) return refuse(404, "Flag not found");
  if (method === "DELETE") flags.delete(key!);
  if (method === "PUT") flags.set(key!, stored(json));
  return ok(flags.get(key!) ?? { key });
}

// As at Cloudflare, a read has `case_sensitive` in each comparison, `null` for
// no description, and no `metadata` when there is none.
const stored = (json: any): Flag => ({
  description: null,
  ...json,
  rules: json.rules.map((rule: any) => ({
    ...rule,
    conditions: rule.conditions.map((condition: any) => ({
      case_sensitive: true,
      ...condition,
    })),
  })),
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

type Options = { Key?: string; Enabled?: boolean };

const collect = ({ Key = "new-checkout", Enabled = true }: Options) =>
  collectResourceGraph(
    () => {
      const app = new FlagshipApp("app:shop", { config: { AppName: "shop" } });
      new FlagshipFlag("flag:new-checkout", {
        config: {
          Key,
          Enabled,
          Variations: { on: true, off: false },
          DefaultVariation: "off",
          Rules: [
            {
              priority: 1,
              conditions: [
                { attribute: "plan", operator: "equals", value: "pro" },
              ],
              serve_variation: "on",
            },
          ],
        },
        dependencies: { app },
      });
    },
    { scope },
  );

async function planOf(options: Options = {}, replace: string[] = []) {
  const { resources } = await collect(options);
  const { nodes } = await createPlan({
    resources,
    registry,
    state: runtime.state,
    deploymentId: "shop:dev",
    overrides: {
      replace: replace.map((id) => ({ id })),
      overrideLossProtection: replace,
    },
    ...scope,
  });
  return nodes;
}

async function run(
  workflowId: "deploy" | "destroy",
  options: Options = {},
  params: object = { approval: "all" },
) {
  const { resources } = await collect(options);
  const executionId = `${workflowId}-${++executions}`;
  const common = { runtime, resources, registry, emit: () => {}, executionId };
  await runHoldingDeployment({ ...common, workflowId, params } as Parameters<
    typeof runHoldingDeployment
  >[0]);
}

/** The requests that changed a flag. */
const flagWrites = () =>
  calls
    .filter(({ method, url }) => method !== "GET" && /\/flags(\/|$)/.test(url))
    .map(({ method, url }) => `${method} ${url.split("/flagship/apps/")[1]}`);

const flagsOf = (appId: string) => [...(apps.get(appId)?.keys() ?? [])];

it("creates a flag, changes nothing on the next deploy, updates it and deletes it", async () => {
  await run("deploy");
  expect((await planOf()).map(({ decision }) => decision)).toEqual([
    "noop",
    "noop",
  ]);
  await run("deploy");
  expect(flagWrites()).toEqual(["POST app-1/flags"]);

  await run("deploy", { Enabled: false });
  expect(flagWrites()).toEqual([
    "POST app-1/flags",
    "PUT app-1/flags/new-checkout",
  ]);
  expect(apps.get("app-1")!.get("new-checkout")!.enabled).toBe(false);

  await run("destroy");
  expect(flagWrites().at(-1)).toBe("DELETE app-1/flags/new-checkout");
  expect(apps.size).toBe(0);
});

it("sets back a flag that was switched off outside notation", async () => {
  await run("deploy");
  const flag = apps.get("app-1")!.get("new-checkout")!;
  flag.enabled = false;

  await run("deploy");

  expect(apps.get("app-1")!.get("new-checkout")!.enabled).toBe(true);
});

it("creates a flag again that was deleted outside notation", async () => {
  await run("deploy");
  apps.get("app-1")!.clear();

  await run("deploy");

  expect(flagsOf("app-1")).toEqual(["new-checkout"]);
});

it("doesn't take over an existing flag, also when deploy runs again", async () => {
  await run("deploy", { Key: "other" });
  const theirs = stored({ key: "new-checkout", enabled: false, rules: [] });
  apps.get("app-1")!.set("new-checkout", theirs);

  for (let attempt = 1; attempt <= 2; attempt++) {
    await expect(run("deploy")).rejects.toThrow(
      "The Flagship app app-1 already has a flag with the key new-checkout.",
    );
  }

  expect(apps.get("app-1")!.get("new-checkout")).toBe(theirs);
  // The flag that deploy would have replaced still answers.
  expect(flagsOf("app-1")).toEqual(["other", "new-checkout"]);
});

it("records a flag whose create lost its response", async () => {
  loseCreateReply = true;

  await run("deploy");
  await run("deploy");
  expect(flagWrites()).toEqual(["POST app-1/flags"]);

  await run("destroy");
  expect(apps.size).toBe(0);
});

it("creates the flag with the new key before it deletes the old one", async () => {
  await run("deploy");

  await run("deploy", { Key: "checkout-v2" });

  expect(flagWrites()).toEqual([
    "POST app-1/flags",
    "POST app-1/flags",
    "DELETE app-1/flags/new-checkout",
  ]);
  expect(flagsOf("app-1")).toEqual(["checkout-v2"]);
});

it("creates the flag again in an app that is replaced", async () => {
  await run("deploy");
  const plan = await planOf({}, [APP_RESOURCE]);
  expect(plan.map(({ decision }) => decision)).toEqual(["replace", "replace"]);
  const { instanceHash } = plan.find(({ id }) => id === APP_RESOURCE)!;

  await run(
    "deploy",
    {},
    {
      approval: "all",
      overrides: {
        replace: [{ id: APP_RESOURCE, instanceHash }],
        overrideLossProtection: [APP_RESOURCE],
      },
    },
  );

  expect([...apps.keys()]).toEqual(["app-2"]);
  expect(flagsOf("app-2")).toEqual(["new-checkout"]);
  expect((await planOf()).map(({ decision }) => decision)).toEqual([
    "noop",
    "noop",
  ]);
});

it("deploys a flag with its app and deletes the app last", async () => {
  await runLifecycle(
    FlagshipFlag,
    "ne2e-flag",
    (prefix) => {
      const app = new FlagshipApp("app", { config: { AppName: prefix } });
      const config = {
        Key: prefix,
        Enabled: true,
        Variations: { on: true, off: false },
        DefaultVariation: "off",
      };
      return {
        dependencies: { app },
        config,
        changed: { ...config, Enabled: false },
        drift: config,
      };
    },
    100,
  );
  expect(apps.size).toBe(0);
  expect(
    calls
      .filter((c) => c.method === "DELETE")
      .map((c) => c.url.split("/flagship/apps/")[1]),
  ).toEqual(["app-1/flags/ne2e-flag", "app-1/flags/ne2e-flag", "app-1"]);
});
