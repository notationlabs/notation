import { vi } from "vitest";

/** Makes each call of a client fail, so that none reaches the provider. */
export function refuseCalls(client: object): void {
  for (const [name, method] of Object.entries(client)) {
    if (typeof method !== "function") continue;
    vi.spyOn(client as any, name).mockImplementation(async () => {
      throw new Error(`The test has no answer for ${name}`);
    });
  }
}
