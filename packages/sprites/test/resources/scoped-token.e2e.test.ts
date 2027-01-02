import { setTimeout as sleep } from "node:timers/promises";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import {
  clearHeldCredentials,
  createResourceRegistry,
} from "@notation/reconciler";
import { collectResourceGraph, resource } from "@notation/resource";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import * as v from "valibot";
import { tokens } from "src/resources";
import { describeE2e, runPrefix } from "../e2e";

// Makes tokens only, and no Sprites, so that a run costs nothing.

const api = "https://api.sprites.dev/v1";
const TTL = 30;
const scope = { app: runPrefix, stage: "e2e" };

/** The value that the resource which takes the token holds. */
let vault: string | undefined;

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
    create: async (params) => {
      vault = params.Value;
    },
    update: async (_key, _patch, params) => {
      vault = params.Value;
    },
    read: async (key) => key,
    delete: async () => {},
  });

const call = (path: string, token: string, method = "GET") =>
  fetch(`${api}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Sprites-Api-Version": "2026-12-01",
    },
  });
const status = async (token: string) => (await call("/sprites", token)).status;

describeE2e("ScopedToken", () => {
  /** The IDs of all tokens that the deploys made. */
  const minted: string[] = [];
  let runtime: NodeDurableRuntime;
  let executions = 0;

  beforeAll(() => {
    runtime = new NodeDurableRuntime({
      deployment: scope,
      databasePath: ":memory:",
    });
    const original = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const response = await original(request);
      if (request.method === "POST" && response.status === 201) {
        minted.push(((await response.clone().json()) as { id: string }).id);
      }
      return response;
    });
  });

  afterAll(async () => {
    for (const id of minted) {
      await call(`/tokens/${id}`, process.env.SPRITES_TOKEN!, "DELETE");
    }
    vi.restoreAllMocks();
    clearHeldCredentials();
    runtime?.close();
  });

  async function deploy(withToken = true) {
    clearHeldCredentials();
    const events: unknown[] = [];
    const { resources } = await collectResourceGraph(
      () => {
        if (!withToken) return;
        const token = new tokens.ScopedToken("token", {
          config: {
            Ttl: TTL,
            Description: runPrefix,
            NamePrefix: `${runPrefix}-`,
            Sprites: {
              "*": ["read", "create", "start", "services", "proxy", "destroy"],
            },
          },
        });
        new Vault("vault", {
          config: { Name: "sprites", Value: token.credentials.Value },
        });
      },
      { scope },
    );
    await runHoldingDeployment({
      runtime,
      resources,
      registry: createResourceRegistry([tokens.ScopedToken, Vault]),
      emit: (event) => void events.push(event),
      executionId: `deploy-${++executions}`,
      workflowId: "deploy",
    });
    if (vault) expect(JSON.stringify(events).includes(vault)).toBe(false);
  }

  it("renews a token before and after it expires, and revokes it", async () => {
    await deploy();
    const first = { value: vault!, madeAt: Date.now() };
    expect(await status(first.value)).toBe(200);
    // It can't make or revoke tokens.
    expect((await call("/tokens", first.value)).status).toBe(403);

    await deploy();
    expect(minted).toHaveLength(1);

    // The last third of its lifetime.
    await sleep(first.madeAt + (TTL * 1000 * 2) / 3 + 1500 - Date.now());
    expect(await status(first.value)).toBe(200);
    await deploy();
    expect(minted).toHaveLength(2);
    const second = vault!;
    expect(second === first.value).toBe(false);
    expect(await status(second)).toBe(200);
    const old = await call("/sprites", first.value);
    expect(old.status).toBe(401);
    // Revoked, and not expired.
    expect(await old.text()).toContain("authentication failed");

    await sleep(TTL * 1000 + 1500);
    expect(await (await call("/sprites", second)).text()).toContain("expired");
    await deploy();
    expect(minted).toHaveLength(3);
    const third = vault!;
    expect(await status(third)).toBe(200);

    await deploy(false);
    const destroyed = await call("/sprites", third);
    expect(destroyed.status).toBe(401);
    expect(await destroyed.text()).toContain("authentication failed");
  });
});
