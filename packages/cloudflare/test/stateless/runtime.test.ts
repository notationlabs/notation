import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { connectRemoteRuntime } from "@notation/durable/remote";
import { withRuntime } from "@notation/core";
import {
  DurableStateBackend,
  resourceStateStore,
} from "@notation/reconciler/durable";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { expect, it, vi } from "vitest";

it("preserves remote state across workerd restarts and token rotation", async () => {
  const { outputFiles } = await build({
    entryPoints: [join(import.meta.dirname, "runtime.mjs")],
    bundle: true,
    format: "esm",
    platform: "node",
    external: ["cloudflare:*"],
    write: false,
  });
  const root = mkdtempSync(join(tmpdir(), "remote-state-"));
  const current = randomUUID();
  const staged = randomUUID();
  const deployment = "shop:prod";

  async function serve(
    id: string,
    token: string,
    next: string | undefined,
    test: (url: URL) => Promise<void>,
  ) {
    const worker = new Miniflare({
      ...convertV4MiniflareOptions({
        modules: true,
        script: outputFiles[0].text,
        compatibilityDate: "2026-10-12",
        compatibilityFlags: ["nodejs_compat"],
        host: "127.0.0.1",
        durableObjects: { STATE_DO: { className: "State", useSQLite: true } },
        bindings: {
          STATE_TOKEN: token,
          ...(next && { STATE_TOKEN_NEXT: next }),
          VERSION: { id },
        },
      }),
      resourcePersistencePath: root,
    });

    try {
      await test(await worker.ready);
    } finally {
      await worker.dispose();
    }
  }

  const connect = (url: URL, token: string, key = deployment) =>
    connectRemoteRuntime({
      url: new URL(encodeURIComponent(key), url).href,
      token,
      reconnectTimeout: 1500,
    });
  const health = async (url: URL, token: string) => {
    const reply = await fetch(new URL("health", url), {
      headers: { Authorization: `Bearer ${token}` },
    });
    return [
      reply.status,
      reply.headers.get("x-state-version"),
      reply.headers.get("x-state-slot"),
    ];
  };

  try {
    await serve("v1", current, undefined, async (url) => {
      expect(await health(url, staged)).toEqual([401, "v1", ""]);
      const runtime = await connect(url, current);

      try {
        const state = new DurableStateBackend(runtime.stores, deployment);
        await runtime.stores
          .store(resourceStateStore, state.storeId("db"))
          .update(() => ({
            id: "db",
            type: "test/state",
            provider: "test",
            group: null,
            config: {},
            params: {},
            output: { checkpoint: 42 },
            lastOperation: "create" as const,
            lastOperationAt: new Date().toISOString(),
          }));
      } finally {
        runtime.close();
      }
    });
    await serve("v2", current, staged, async (url) => {
      expect(await health(url, current)).toEqual([200, "v2", "primary"]);
      expect(await health(url, staged)).toEqual([200, "v2", "next"]);
      const other = await connect(url, staged, "shop:dev");

      try {
        expect(
          await new DurableStateBackend(other.stores, deployment).get("db"),
        ).toBeUndefined();
      } finally {
        other.close();
      }
    });
    await serve("v3", staged, undefined, async (url) => {
      expect(await health(url, current)).toEqual([401, "v3", ""]);
      await expect(connect(url, current)).rejects.toThrow();
      vi.stubEnv("NOTATION_STATE_TOKEN", staged);

      try {
        await withRuntime(
          {
            deployment: {
              app: "shop",
              stage: "prod",
              state: { url: url.origin },
            },
          },
          async (runtime) => {
            expect(await runtime.state.get("db")).toMatchObject({
              output: { checkpoint: 42 },
            });
          },
        );
      } finally {
        vi.unstubAllEnvs();
      }
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
