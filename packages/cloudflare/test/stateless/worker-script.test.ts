import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { fs, sources } from "@notation/std/stateless";
import { kv, workers } from "src/stateless";
import { deploy as deployGraph } from "./deploy";
import { calls } from "../mock-api";
import { bundle, fakeWorkers, name, writes } from "./worker-cloud";

describe("stateless WorkerScript", () => {
  const fileSource = (filePath: string) =>
    new fs.File("bundle", { config: { filePath } });

  async function deployCode(owner = "shop") {
    const script = await deployGraph(
      () =>
        new workers.WorkerScript("api", {
          name,
          owner,
          config: { CompatibilityDate: "2026-10-15" },
          dependencies: { code: fileSource("index.mjs") },
        }),
    );
    return script.output;
  }

  it("publishes only changed code and refuses to overwrite a foreign Worker", async () => {
    const cloud = fakeWorkers();
    const first = await deployCode();
    expect(first.ScriptName).toBe(name);
    expect(writes()).toEqual(["POST", "POST"]);
    calls.length = 0;
    expect(await deployCode()).toEqual(first);
    expect(writes()).toEqual([]);
    bundle(2);
    expect((await deployCode()).CodeSha256).not.toBe(first.CodeSha256);
    expect(writes()).toEqual(["POST"]);
    calls.length = 0;
    await expect(deployCode("another-app")).rejects.toThrow("Unowned Worker");
    cloud.versions[1].bindings.push({ type: "secret_text", name: "EXTRA" });
    bundle(3);
    await expect(deployCode()).rejects.toThrow("Refusing to replace bindings");
    expect(writes()).toEqual([]);
  });

  it("resolves KV bindings and publishes only changes to readable bindings", async () => {
    const cloud = fakeWorkers();
    const run = (text?: string) =>
      deployGraph(() => {
        const cache = new kv.KVNamespace("cache", {
          config: { Title: "cache" },
        });
        return new workers.WorkerScript("api", {
          name,
          owner: "shop",
          dependencies: { code: fileSource("index.mjs") },
          config: {
            CompatibilityDate: "2026-10-15",
            Bindings: [
              {
                type: "kv_namespace",
                name: "CACHE",
                namespace_id: cache.outputRef("NamespaceId"),
              },
              ...(text
                ? [{ type: "plain_text" as const, name: "THEME", text }]
                : []),
            ],
          },
        });
      });
    await run();
    await run("dark");
    cloud.versions[1].bindings.reverse();
    await run("dark");
    expect(cloud.versions).toHaveLength(2);
    await run("light");
    expect(cloud.versions[2].bindings).toEqual([
      { type: "kv_namespace", name: "CACHE", namespace_id: "opaque-id" },
      { type: "plain_text", name: "THEME", text: "light" },
    ]);
    await run();
    expect(cloud.versions[3].bindings).toEqual(cloud.versions[0].bindings);
    calls.length = 0;
    cloud.versions[3].bindings.push({ type: "unknown", name: "OTHER" });
    await expect(run("dark")).rejects.toThrow("Refusing to replace bindings");
    expect(writes()).toEqual([]);
  });

  it("ignores the second ID that Cloudflare returns for a D1 binding", async () => {
    const cloud = fakeWorkers();
    const run = () =>
      deployGraph(
        () =>
          new workers.WorkerScript("api", {
            name,
            owner: "shop",
            dependencies: { code: fileSource("index.mjs") },
            config: {
              CompatibilityDate: "2026-10-15",
              Bindings: [{ type: "d1", name: "DB", database_id: "db1" }],
            },
          }),
      );
    await run();
    (cloud.versions[0].bindings[0] as any).id = "db1";
    await run();
    expect(cloud.versions).toHaveLength(1);

    (cloud.versions[0].bindings[0] as any).id = "db2";
    await expect(run()).rejects.toThrow("Unsupported fields on binding DB");
  });

  it("ignores the default service environment but refuses to discard an entrypoint", async () => {
    const cloud = fakeWorkers();
    const service = {
      type: "service" as const,
      name: "BACKEND",
      service: "backend",
    };
    const run = () =>
      deployGraph(
        () =>
          new workers.WorkerScript("api", {
            name,
            owner: "shop",
            dependencies: { code: fileSource("index.mjs") },
            config: { CompatibilityDate: "2026-10-15", Bindings: [service] },
          }),
      );
    await run();
    calls.length = 0;
    cloud.versions[0].bindings = [{ ...service, environment: "production" }];
    await run();
    cloud.versions[0].bindings = [{ ...service, entrypoint: "Admin" }];
    bundle(2);
    await expect(run()).rejects.toThrow(
      "Unsupported fields on binding BACKEND",
    );
    expect(writes()).toEqual([]);
  });

  it("waits for Worker version visibility without publishing twice", async () => {
    const cloud = fakeWorkers();
    vi.useFakeTimers();
    vi.setTimerTickMode("nextTimerAsync");
    cloud.versionsNotFound = true;
    await deployCode();
    cloud.lag.versions = cloud.lag.deployments = 2;
    await deployCode();
    expect(writes()).toEqual(["POST", "POST"]);
  });

  it("confirms a committed upload after a server error without publishing twice", async () => {
    const cloud = fakeWorkers();
    vi.useFakeTimers();
    vi.setTimerTickMode("nextTimerAsync");
    cloud.failure = "after version";
    const first = await deployCode();
    bundle(2);
    expect((await deployCode()).CodeSha256).not.toBe(first.CodeSha256);
    expect(cloud.versions).toHaveLength(2);
    expect(writes()).toEqual(["POST", "POST", "POST"]);
  });

  it.each(["before version", "other upload"])(
    "requires the exact upload tag after an ambiguous error: %s",
    async (failure) => {
      const cloud = fakeWorkers();
      await deployCode();
      bundle(2);
      calls.length = 0;
      cloud.failure = failure;
      vi.useFakeTimers();
      vi.setTimerTickMode("nextTimerAsync");
      await expect(deployCode()).rejects.toThrow("Upload failed");
      expect(writes()).toEqual(["POST"]);
      expect(calls.at(-1)?.method).toBe("GET");
    },
  );

  it("backs off on throttled creation, publication and confirmation", async () => {
    const cloud = fakeWorkers();
    cloud.throttleOnce.add("POST /workers");
    cloud.throttleOnce.add(`POST /workers/${name}/versions`);
    cloud.throttleOnce.add(`GET /workers/${name}/versions/v1`);
    vi.useFakeTimers();
    const start = Date.now();
    const pending = deployCode();
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(() => expect(writes()).toHaveLength(3));
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(() => expect(cloud.throttleOnce.size).toBe(0));
    await vi.runAllTimersAsync();
    await pending;
    expect(Date.now() - start).toBeGreaterThanOrEqual(15000);
    expect(cloud.versions).toHaveLength(1);
  });

  it.each([false, true])(
    "uploads a secret called __proto__ (given as { secret }: %s)",
    async (wrapped) => {
      const cloud = fakeWorkers();
      vi.stubEnv("FIRST_VALUE", randomUUID());
      await deployGraph(() => {
        const { credentials } = new sources.Env("a", {
          config: { key: "FIRST_VALUE", version: "stable" },
        });
        const secret = credentials.value;
        return new workers.WorkerScript("api", {
          name,
          owner: "shop",
          dependencies: { code: fileSource("index.mjs") },
          config: {
            CompatibilityDate: "2026-10-15",
            Secrets: { ["__proto__"]: wrapped ? { secret } : secret },
          },
        });
      });
      expect(cloud.versions[0].bindings).toMatchObject([
        { type: "secret_text", name: "__proto__" },
      ]);
    },
  );

  it("rotates one credential without loading the other and repairs a missing binding", async () => {
    const cloud = fakeWorkers();
    const first = randomUUID();
    const second = randomUUID();
    const run = (version: string) =>
      deployGraph(() => {
        const a = new sources.Env("a", {
          config: { key: "FIRST_VALUE", version: "stable" },
        });
        const b = new sources.Env("b", {
          config: { key: "SECOND_VALUE", version },
        });
        return new workers.WorkerScript("api", {
          name,
          owner: "shop",
          dependencies: { code: fileSource("index.mjs") },
          config: {
            CompatibilityDate: "2026-10-15",
            Secrets: {
              STATE_TOKEN: a.credentials.value,
              STATE_TOKEN_NEXT: b.credentials.value,
            },
          },
        });
      });
    vi.stubEnv("FIRST_VALUE", first);
    vi.stubEnv("SECOND_VALUE", second);
    const script = await run("1");

    for (const text of [first, second]) {
      expect(JSON.stringify([script.output, cloud.versions])).not.toContain(
        text,
      );
    }

    vi.stubEnv("FIRST_VALUE", undefined);
    vi.stubEnv("SECOND_VALUE", cloud.rotate.candidate);
    await run("2");
    expect(await cloud.accepts(first)).toBe(true);
    expect(await cloud.accepts(second)).toBe(false);
    expect(await cloud.accepts(cloud.rotate.candidate)).toBe(true);
    vi.stubEnv("SECOND_VALUE", undefined);
    await run("2");
    expect(cloud.versions).toHaveLength(2);
    cloud.versions[1].bindings.pop();
    await expect(run("2")).rejects.toThrow("SECOND_VALUE is not set");
    expect(cloud.versions).toHaveLength(2);
    vi.stubEnv("SECOND_VALUE", cloud.rotate.candidate);
    await run("2");
    expect(cloud.versions[2].bindings).toHaveLength(2);
  });

  it("updates and resets Worker log settings without publishing a version", async () => {
    const cloud = fakeWorkers();
    const run = () =>
      deployGraph(
        () =>
          new workers.WorkerScript("api", {
            name,
            owner: "shop",
            dependencies: { code: fileSource("index.mjs") },
            config: {
              CompatibilityDate: "2026-10-15",
              Logpush: true,
              Observability: { enabled: true, head_sampling_rate: 0.25 },
              TailConsumers: [{ service: "logs" }],
            },
          }),
      );
    await deployCode();
    calls.length = 0;
    await run();
    expect(cloud.worker).toMatchObject({
      logpush: true,
      observability: { enabled: true, head_sampling_rate: 0.25 },
      tail_consumers: [{ name: "logs" }],
    });
    await run();
    expect(writes()).toEqual(["PATCH"]);
    await deployCode();
    expect(cloud.worker).toMatchObject({
      logpush: false,
      observability: { enabled: false },
      tail_consumers: [],
    });
    expect(writes()).toEqual(["PATCH", "PATCH"]);
  });

  it("resumes an owned empty Worker after waiting for delayed versions", async () => {
    const cloud = fakeWorkers();
    cloud.interrupt = "worker";
    await expect(deployCode()).rejects.toThrow();
    expect(cloud.worker?.tags).toContain("notation:owner:shop");
    cloud.lag.deployments = 15;
    vi.useFakeTimers();
    const resumed = deployCode();
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(writes()).toEqual(["POST"]);
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(cloud.versions).toHaveLength(1));
    await vi.runAllTimersAsync();
    await resumed;
    expect(writes()).toEqual(["POST", "POST"]);
    expect(cloud.versions).toHaveLength(1);
  });

  it("rejects stateful namespace transfers before deploying code", () => {
    fakeWorkers();
    expect(
      () =>
        new workers.WorkerScript("api", {
          name,
          owner: "shop",
          config: {
            CompatibilityDate: "2026-10-15",
            // @ts-expect-error Transfers require history.
            DurableObjectTransferSources: [],
          },
          dependencies: { code: fileSource("index.mjs") },
        }),
    ).toThrow("Cannot observe DurableObjectTransferSources");
    expect(calls).toEqual([]);
  });
});
