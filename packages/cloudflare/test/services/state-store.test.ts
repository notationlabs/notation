import { readFileSync } from "node:fs";
import { stateStore } from "@notation/cloudflare/services";
import { NodeDurableRuntime } from "@notation/core";
import { statelessRun } from "@notation/reconciler";
import { deployLookup, resolveOutputRefs } from "@notation/resource";
import { sources } from "@notation/std/stateless";
import { expect, it, vi } from "vitest";
import { calls } from "../mock-api";
import { deploy } from "../stateless/deploy";
import { fakeWorkers, name, origin, writes } from "../stateless/worker-cloud";

const app = "shop";

function install(
  candidate: string,
  action: "create" | "upgrade" | "repair" = "create",
  url?: string,
) {
  vi.stubEnv("CANDIDATE", candidate);
  return deploy(() => {
    const token = new sources.Env("token", { config: { key: "CANDIDATE" } })
      .credentials.value;
    return stateStore({ name, url, token }).provision({ app, token, action });
  });
}

it("checks and deploys the packaged runtime and inherits its token across upgrades", async () => {
  const cloud = fakeWorkers();
  const store = stateStore({ name });
  expect(await store.check({ app })).toBeUndefined();
  expect(writes()).toEqual([]);
  const { url } = await install(cloud.install.candidate);
  expect(resolveOutputRefs(url, deployLookup)).toBe(origin);
  expect(cloud.versions[0].modules).toMatchObject([
    {
      content_base64: readFileSync(
        new URL("../../dist/services/runtime.mjs", import.meta.url),
        "base64",
      ),
    },
  ]);
  calls.length = 0;
  expect(await store.check({ app })).toEqual({ url: origin, enabled: true });
  await install(cloud.rotate.candidate, "upgrade", `${origin}/`);
  expect(writes()).toEqual([]);
  Object.assign(cloud.versions[0].modules[0] as object, {
    content_base64: "b2xk",
  });
  await install(cloud.rotate.candidate, "upgrade");
  expect(writes()).toEqual(["POST"]);
  expect(await cloud.accepts(cloud.install.candidate)).toBe(true);
  expect(await cloud.accepts(cloud.rotate.candidate)).toBe(false);
});

it("rejects a different workers.dev origin before writing", async () => {
  const cloud = fakeWorkers();
  await expect(
    install(cloud.install.candidate, "create", origin.replace("team", "other")),
  ).rejects.toThrow("does not match");
  expect(writes()).toEqual([]);
});

it("refuses to replace an existing token when its revision cannot be confirmed", async () => {
  const cloud = fakeWorkers();
  await install(cloud.install.candidate);
  calls.length = 0;
  Object.assign(cloud.versions[0], { annotations: {} });
  await expect(install(cloud.rotate.candidate, "upgrade")).rejects.toThrow(
    "Refusing to replace existing Worker secrets",
  );
  expect(writes()).toEqual([]);
});

it("does not claim an empty app Worker as an interrupted state store", async () => {
  const cloud = fakeWorkers();
  cloud.worker = { name, tags: ["notation:owner:shop"] };
  await expect(stateStore({ name }).check({ app })).rejects.toThrow(
    "no deployment",
  );
  await expect(install(cloud.install.candidate)).rejects.toThrow(
    "outside this service",
  );
  expect(writes()).toEqual([]);
});

it("resumes an interrupted creation only after the Worker stays empty", async () => {
  const cloud = fakeWorkers();
  cloud.interrupt = "worker";
  await expect(install(cloud.install.candidate)).rejects.toThrow();
  cloud.interrupt = "";
  calls.length = 0;
  expect(await stateStore({ name }).check({ app })).toBeUndefined();
  await expect(
    stateStore({ name, url: origin }).check({ app }),
  ).rejects.toThrow("no deployment");
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
  const start = Date.now();
  await install(cloud.install.candidate);
  expect(Date.now() - start).toBeGreaterThanOrEqual(20000);
  expect(writes()).toEqual(["POST", "PATCH"]);
  expect(cloud.versions).toHaveLength(1);
});

it("repairs only the route after an interrupted publication", async () => {
  const cloud = fakeWorkers();
  cloud.interrupt = "version";
  await expect(install(cloud.install.candidate)).rejects.toThrow();
  cloud.interrupt = "";
  calls.length = 0;
  const store = stateStore({ name });
  expect(await store.check({ app })).toEqual({ url: origin, enabled: false });
  const scope = { app, stage: "prod" };
  const source = vi.fn();
  await expect(
    NodeDurableRuntime.deployStore(scope, store, "deploy", source),
  ).rejects.toThrow("notation state deploy");
  await expect(
    NodeDurableRuntime.deployStore(
      scope,
      stateStore({ name, url: origin }),
      "state deploy",
      source,
    ),
  ).rejects.toThrow("pinned state store is disabled");
  expect(source).not.toHaveBeenCalled();
  await expect(install(cloud.install.candidate)).rejects.toThrow(
    "already has a deployment",
  );
  expect(writes()).toEqual([]);
  await install(cloud.install.candidate, "repair");
  expect(writes()).toEqual(["PATCH"]);
  expect(cloud.worker?.subdomain?.enabled).toBe(true);
});

it("does not enable a disabled route when the uploaded code differs", async () => {
  const cloud = fakeWorkers();
  cloud.interrupt = "version";
  await expect(install(cloud.install.candidate)).rejects.toThrow();
  cloud.interrupt = "";
  cloud.versions[0].modules[0].content_base64 = "b2xk";
  calls.length = 0;
  await expect(install(cloud.install.candidate, "repair")).rejects.toThrow(
    "different Worker version",
  );
  expect(writes()).toEqual([]);
});

it("retries throttled deployment reads and delayed versions without writing", async () => {
  const cloud = fakeWorkers();
  await install(cloud.install.candidate);
  calls.length = 0;
  cloud.throttleOnce.add(`GET /scripts/${name}/deployments`);
  cloud.lag.version = 1;
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
  const store = stateStore({ name });
  const run = statelessRun({ app, stage: "prod" });
  expect(await run.read(name, () => store.check({ app }))).toEqual({
    url: origin,
    enabled: true,
  });
  expect(cloud.throttleOnce.size).toBe(0);
  expect(writes()).toEqual([]);
});

it("does not treat a different owner, missing bindings or an enabled Worker with no deployment as absent", async () => {
  const cloud = fakeWorkers();
  await install(cloud.install.candidate);
  calls.length = 0;
  const store = stateStore({ name });
  await expect(store.check({ app: "other" })).rejects.toThrow("Unowned Worker");
  cloud.versions[0].bindings = [];
  await expect(store.check({ app })).rejects.toThrow("Invalid state bindings");
  cloud.versions.length = 0;
  await expect(store.check({ app })).rejects.toThrow("no deployment");
  expect(writes()).toEqual([]);
});
