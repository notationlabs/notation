import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { NodeDurableRuntime, serveState } from "@notation/core";
import { declareDetached } from "@notation/resource";
import { sources } from "@notation/std/stateless";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { expect, it, onTestFinished, vi } from "vitest";

async function startStore() {
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: readFileSync(
        new URL("../../dist/services/runtime.mjs", import.meta.url),
        "utf8",
      ),
      compatibilityDate: "2026-10-12",
      compatibilityFlags: ["nodejs_compat"],
      host: "127.0.0.1",
      durableObjects: { STATE_DO: { className: "State", useSQLite: true } },
      bindings: { STATE_TOKEN: "token", VERSION: { id: "v1" } },
    }),
  );
  onTestFinished(() => worker.dispose());
  return (await worker.ready).origin;
}

/** One machine's state client, as the Blood CLI starts it. */
async function connect(url: string) {
  const token = declareDetached(
    () => new sources.Env("state", { config: { key: "TEST_STORE_TOKEN" } }),
  );
  const runtime = await NodeDurableRuntime.open({
    deployment: {
      app: "shop",
      stage: "prod",
      state: { url, token: token.credentials.value },
    },
  });
  const input = new PassThrough();
  const replies: ((reply: unknown) => void)[] = [];
  const greeted = new Promise((resolve) => replies.push(resolve));
  const done = serveState(runtime, {
    input,
    write: (line) => replies.shift()!(JSON.parse(line)),
  });
  onTestFinished(async () => {
    input.end();
    await done;
    runtime.close();
  });
  await greeted;
  return (request: object) =>
    new Promise((resolve) => {
      replies.push(resolve);
      input.write(`${JSON.stringify(request)}\n`);
    });
}

// The leases use the store's clock, not that of the machine. The store runs in
// another process, so the changed clock is only that of the second machine.
it.each([61_000, 3_600_000, -61_000])(
  "refuses a second deploy from a machine whose clock is off by %d ms",
  async (skew) => {
    vi.stubEnv("TEST_STORE_TOKEN", "token");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const url = await startStore();
    const first = await connect(url);
    expect(await first({ op: "lock" })).toEqual({});

    const now = Date.now.bind(Date);
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + skew);
    try {
      const second = await connect(url);
      expect(await second({ op: "lock" })).toEqual({
        error: "Another deploy of shop:prod is running",
      });
    } finally {
      clock.mockRestore();
    }
    expect(await first({ op: "renew" })).toEqual({});
  },
  30_000,
);
