import { expect, it, vi } from "vitest";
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
