import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import {
  clearHeldCredentials,
  createResourceRegistry,
} from "@notation/reconciler";
import { collectResourceGraph, resource } from "@notation/resource";
import * as v from "valibot";
import { tokens } from "src/resources";

// These tests run whole deploys, because deploy decides when a token is
// replaced, and in which order.

const scope = { app: "hub", stage: "dev" };
const DAY = 86_400_000;
const YEAR = 365 * DAY;
const start = Date.parse("2027-01-01T00:00:00Z");

/** What happened at Sprites and in the vault, in order. */
let log: string[];
/** The value of each live token, by ID. */
let live: Map<string, string>;
let vault: string | undefined;
let minted: number;
let refuse: boolean;
let vaultFails: boolean;
let runtime: NodeDurableRuntime;
let executions: number;

const Vault = resource<{
  Key: { Name: string };
  CreateParams: { Name: string; Value: string };
  UpdateParams: { Value: string };
  ReadResult: {};
}>({ type: "test/vault/Secret", provider: "test", deletes: false })
  .defineSchema({
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.string(),
    },
    Value: {
      propertyType: "param",
      presence: "required",
      sensitive: true,
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async (params) => store("create", params.Value),
    update: async (_key, _patch, params) => store("update", params.Value),
    read: async (key) => key,
    delete: async () => {},
  });

function store(operation: string, value: string) {
  if (vaultFails) throw new Error("The vault is down");
  vault = value;
  log.push(`${operation} vault`);
}

beforeEach(() => {
  vi.stubEnv("SPRITES_TOKEN", "parent");
  vi.useFakeTimers({ now: start, toFake: ["Date"] });
  log = [];
  live = new Map();
  vault = undefined;
  minted = 0;
  refuse = false;
  vaultFails = false;
  executions = 0;
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (request.method === "POST") {
      if (refuse) {
        log.push("refuse");
        return Response.json({ error: "unknown sprite" }, { status: 400 });
      }
      const { ttl } = (await request.json()) as { ttl: number };
      const id = `t${++minted}`;
      live.set(id, `secret-value-${minted}`);
      log.push(`mint ${id}`);
      return Response.json(
        {
          id,
          token: live.get(id),
          expires_at: new Date(Date.now() + ttl * 1000).toISOString(),
        },
        { status: 201 },
      );
    }
    const id = new URL(request.url).pathname.split("/").at(-1)!;
    live.delete(id);
    log.push(`revoke ${id}`);
    return new Response(null, { status: 204 });
  });
});

afterEach(() => {
  runtime.close();
  clearHeldCredentials();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** Deploys on a day after the first one, and returns what it did. */
async function deployOn(
  day: number,
  config: { NamePrefix?: string; Description?: string } = {},
) {
  vi.setSystemTime(start + day * DAY);
  log = [];
  // Another process would hold no values.
  clearHeldCredentials();
  const events: unknown[] = [];
  const { resources } = await collectResourceGraph(
    () => {
      const token = new tokens.ScopedToken("hub", {
        config: { Ttl: YEAR / 1000, Sprites: { "*": ["read"] }, ...config },
      });
      new Vault("vault", {
        config: { Name: "sprites", Value: token.credentials.Value },
      });
    },
    { scope },
  );
  try {
    await runHoldingDeployment({
      runtime,
      resources,
      registry: createResourceRegistry([tokens.ScopedToken, Vault]),
      emit: (event) => void events.push(event),
      executionId: `deploy-${++executions}`,
      workflowId: "deploy",
    });
  } finally {
    expect(JSON.stringify(events)).not.toContain("secret-value");
  }
  return log;
}

it("keeps a token for two thirds of its lifetime, and then renews it without a gap", async () => {
  expect(await deployOn(0)).toEqual(["mint t1", "create vault"]);
  expect(await deployOn(243)).toEqual([]);
  expect(await deployOn(250)).toEqual(["mint t2", "update vault", "revoke t1"]);
  expect([...live.values()]).toEqual([vault]);
  expect(await deployOn(251)).toEqual([]);
});

it("renews a token that has expired", async () => {
  await deployOn(0);
  // Sprites might refuse to revoke it, which would fail every deploy.
  expect(await deployOn(400)).toEqual(["mint t2", "update vault"]);
});

it("keeps the old token if Sprites refuses the new one", async () => {
  await deployOn(0);
  refuse = true;
  await expect(deployOn(250)).rejects.toThrow();
  expect(log).toEqual(["refuse"]);
  expect([...live.values()]).toEqual([vault]);

  refuse = false;
  expect(await deployOn(251)).toEqual(["mint t2", "update vault", "revoke t1"]);
});

it("makes the new token first when a param changes", async () => {
  await deployOn(0);
  expect(await deployOn(1, { NamePrefix: "factory-" })).toEqual([
    "mint t2",
    "update vault",
    "revoke t1",
  ]);
});

it("recovers from a renewal that stopped halfway when the description changes", async () => {
  await deployOn(0);
  vaultFails = true;
  await expect(deployOn(250)).rejects.toThrow();
  expect(log).toEqual(["mint t2"]);
  expect(live.get("t1")).toBe(vault);

  vaultFails = false;
  await expect(deployOn(251)).rejects.toThrow("current value");
  expect(live.get("t1")).toBe(vault);

  const recovery = await deployOn(252, { Description: "Again" });
  expect(recovery.slice(0, 2)).toEqual(["mint t3", "update vault"]);
  expect([...live.values()]).toEqual([vault]);
});
