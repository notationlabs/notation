import { expect, vi } from "vitest";
import { calls } from "../mock-api";

export async function interruptEachRequest(
  setup: () => Promise<{
    deploy: () => Promise<unknown>;
    verify: () => Promise<void> | void;
  }>,
  expectedWrites: readonly string[],
) {
  const baseline = await setup();
  calls.length = 0;
  await baseline.deploy();
  const trace = calls.map(({ method, url }) => `${method} ${url}`);
  const writes = () =>
    calls.filter((c) => c.method !== "GET").map((c) => c.method);
  expect(writes()).toEqual(expectedWrites);
  await baseline.verify();

  for (const [index, request] of trace.entries()) {
    for (const when of ["before", "after"]) {
      const label = `${when} #${index + 1} ${request}`;
      const { deploy, verify } = await setup();
      calls.length = 0;
      const fetch = vi.mocked(globalThis.fetch);
      const respond = fetch.getMockImplementation()!;
      let attempt = 0;
      let interrupted: string | undefined;
      const disconnected: string[] = [];
      fetch.mockImplementation(async (url, init) => {
        if (interrupted) {
          disconnected.push(init?.method ?? "GET");
          throw new TypeError("disconnected");
        }

        if (attempt++ !== index) return respond(url, init);

        if (when === "after") await respond(url, init);

        interrupted = `${init?.method ?? "GET"} ${url}`;
        throw new TypeError("interrupted request");
      });

      try {
        await expect(deploy(), label).rejects.toThrow();
        expect(interrupted, label).toBe(request);
        expect(
          disconnected.filter((method) => method !== "GET"),
          label,
        ).toEqual([]);
      } finally {
        fetch.mockImplementation(respond);
      }

      await deploy();
      expect(writes(), label).toEqual(expectedWrites);
      await verify();
      calls.length = 0;
      await deploy();
      expect(writes(), label).toEqual([]);
      await verify();
    }
  }
}
