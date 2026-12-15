import { expect, it, vi } from "vitest";
import { fs } from "@notation/std/stateless";
import { workers } from "src/stateless";
import { calls } from "../mock-api";
import { deploy } from "./deploy";
import { fakeWorkers, name, origin, writes } from "./worker-cloud";

function run(PreviewsEnabled?: boolean) {
  return deploy(() => {
    const code = new fs.File("code", { config: { filePath: "index.mjs" } });
    const script = new workers.WorkerScript("script", {
      name,
      owner: "shop",
      config: { CompatibilityDate: "2026-10-15" },
      dependencies: { code },
    });
    return new workers.WorkerSubdomain("url", {
      config: { PreviewsEnabled },
      dependencies: { script },
    });
  });
}

it("enables previews by default and updates only the subdomain when they change", async () => {
  const cloud = fakeWorkers();
  expect((await run()).output.Url).toBe(origin);
  expect(cloud.worker?.subdomain).toEqual({
    enabled: true,
    previews_enabled: true,
  });
  calls.length = 0;
  await run(true);
  expect(writes()).toEqual([]);
  await run(false);
  expect(cloud.worker?.subdomain).toEqual({
    enabled: true,
    previews_enabled: false,
  });
  await run(false);
  expect(writes()).toEqual(["PATCH"]);
});

it("waits for Cloudflare to report the enabled route without enabling it again", async () => {
  const cloud = fakeWorkers();
  await run();
  cloud.worker!.subdomain!.enabled = false;
  cloud.lag.route = 3;
  calls.length = 0;
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
  expect((await run()).output.Url).toBe(origin);
  expect(cloud.lag.route).toBeLessThan(0);
  expect(writes()).toEqual(["PATCH"]);
});

it("confirms an ambiguous route change without writing again while reads lag", async () => {
  const cloud = fakeWorkers();
  cloud.failure = "after route";
  cloud.lag.route = 3;
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
  expect((await run(false)).output.Url).toBe(origin);
  expect(cloud.lag.route).toBeLessThan(0);
  expect(writes()).toEqual(["POST", "POST", "PATCH"]);
});

it.each([
  ["before route", "Route failed"],
  ["reject route", "Denied"],
])("does not accept stale preview settings on %s", async (failure, message) => {
  const cloud = fakeWorkers();
  await run(true);
  calls.length = 0;
  cloud.failure = failure;
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
  await expect(run(false)).rejects.toThrow(message);
  expect(writes()).toEqual(["PATCH"]);

  if (failure === "reject route") expect(calls.at(-1)?.method).toBe("PATCH");
});
