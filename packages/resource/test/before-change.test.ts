import { expect, it, vi } from "vitest";
import { beforeChange, setBeforeChange } from "../src/before-change";

it("shares the deployment check with a provider's own copy of resource", async () => {
  const lease = new AbortController();
  const lost = async () => {
    throw new Error("lost the lock");
  };
  setBeforeChange(lost, () => lease.signal);
  try {
    vi.resetModules();
    const provider = await import("../src/before-change");
    expect(provider.beforeChange).not.toBe(beforeChange);
    await expect(provider.beforeChange()).rejects.toThrow("lost the lock");
    expect(provider.changeSignal()).toBe(lease.signal);
  } finally {
    setBeforeChange(async () => {});
  }
});
