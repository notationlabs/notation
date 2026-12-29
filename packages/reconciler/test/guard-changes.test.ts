import { expect, it, onTestFinished, vi } from "vitest";
import { guardChanges } from "../src/guard-changes";

it("keeps checking the running deploy when a provider loads another copy", async () => {
  const send = globalThis.fetch;
  vi.resetModules();
  const provider = await import("../src/guard-changes");
  expect(provider.guardChanges).not.toBe(guardChanges);
  const { beforeChange } = await import("@notation/resource");
  const lost = async () => {
    throw new Error("lost the lock");
  };
  await expect(guardChanges(lost, beforeChange)).rejects.toThrow(
    "lost the lock",
  );
  expect(globalThis.fetch).toBe(send);
});

it("sends a change with a redirect mode that Cloudflare Workers accept", async () => {
  const key = Symbol.for("@notation/reconciler/guard-changes");
  const shared = globalThis as { [key]?: unknown };
  const before = { checks: shared[key], fetch: globalThis.fetch };
  onTestFinished(() => {
    shared[key] = before.checks;
    globalThis.fetch = before.fetch;
  });
  const answers = [
    new Response("created"),
    new Response(null, { status: 307, headers: { location: "/second" } }),
  ];
  const send = vi.fn(async (_input: unknown, init?: RequestInit) => {
    if (init?.redirect === "error") {
      throw new TypeError("Invalid redirect value.");
    }
    return answers.shift()!;
  });
  delete shared[key];
  globalThis.fetch = send as typeof fetch;
  vi.resetModules();
  const worker = await import("../src/guard-changes");

  const change = () =>
    worker.guardChanges(
      async () => {},
      () => fetch("https://example.com/first", { method: "POST" }),
    );
  expect(await (await change()).text()).toBe("created");
  await expect(change()).rejects.toThrow("fetch failed");
  expect(send).toHaveBeenCalledTimes(2);
});
