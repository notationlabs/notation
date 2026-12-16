import { readFileSync } from "node:fs";
import { stateStore } from "@notation/cloudflare/services";
import { NodeDurableRuntime } from "@notation/core";
import { statelessRun } from "@notation/reconciler";
import {
  declareDetached,
  deployLookup,
  isCredentialSource,
  resolveOutputRefs,
} from "@notation/resource";
import { secrets, sources } from "@notation/std/stateless";
import { assert, expect, it, vi } from "vitest";
import { calls } from "../mock-api";
import { deploy } from "../stateless/deploy";
import { fakeWorkers, name, origin, writes } from "../stateless/worker-cloud";

const app = "shop";

function candidate() {
  return new sources.Env("token", { config: { key: "CANDIDATE" } });
}

function configuredStore(url?: string) {
  return stateStore({
    name,
    url,
    token: declareDetached(candidate).credentials.value,
  });
}

function install(
  value: string,
  action: "create" | "upgrade" | "repair" = "create",
  url?: string,
) {
  vi.stubEnv("CANDIDATE", value);
  return deploy(() => {
    const token = candidate().credentials.value;
    return stateStore({ name, url, token }).provision({ app, token, action });
  });
}

it("requires an explicit token and refuses competing initializers", () => {
  // @ts-expect-error A managed store cannot infer where to save a token.
  expect(() => stateStore({ name })).toThrow(/requires a token/);

  const initialValue = vi.fn(() => "unused");
  const token = declareDetached(() => {
    const token = new secrets.Dotenv("token", {
      config: { path: ".env", key: "STORE", initialValue },
    });

    expect(() => stateStore({ name, token })).toThrow(
      /already has a credential producer/,
    );
    return token;
  });
  expect(() =>
    stateStore({ name, token: token.credentials.value }),
  ).not.toThrow();
  expect(initialValue).not.toHaveBeenCalled();
});

it("checks and deploys the packaged runtime and inherits its token across upgrades", async () => {
  const cloud = fakeWorkers();
  const store = configuredStore();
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
  await expect(configuredStore().check({ app })).rejects.toThrow(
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
  expect(await configuredStore().check({ app })).toBe("unpublished");
  await expect(configuredStore(origin).check({ app })).rejects.toThrow(
    "no deployment",
  );
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
  const start = Date.now();
  await install(cloud.install.candidate);
  expect(Date.now() - start).toBeGreaterThanOrEqual(20000);
  expect(writes()).toEqual(["POST", "PATCH"]);
  expect(cloud.versions).toHaveLength(1);
});

it("never generates a replacement while the first deployment is invisible", async () => {
  const cloud = fakeWorkers();
  cloud.interrupt = "version";
  await expect(install(cloud.install.candidate)).rejects.toThrow();
  cloud.interrupt = "";
  cloud.lag.deployments = 1;
  calls.length = 0;

  const token = new secrets.Dotenv("token", {
    config: { path: ".env", key: "STORE" },
  });
  const store = stateStore({ name, token });
  await expect(
    NodeDurableRuntime.deployStore(
      { app, stage: "prod" },
      store,
      "state deploy",
    ),
  ).rejects.toThrow(/STORE is not set/);
  expect(writes()).toEqual([]);
  expect(await store.check({ app })).toEqual({ url: origin, enabled: false });
});

it("repairs only the route after an interrupted publication", async () => {
  const cloud = fakeWorkers();
  cloud.interrupt = "version";
  await expect(install(cloud.install.candidate)).rejects.toThrow();
  cloud.interrupt = "";
  calls.length = 0;
  const token = declareDetached(candidate).credentials.value;
  assert(isCredentialSource(token.resource));
  const read = vi.spyOn(token.resource, "readSource");
  const store = stateStore({ name, token });
  expect(await store.check({ app })).toEqual({ url: origin, enabled: false });
  const scope = { app, stage: "prod" };
  await expect(
    NodeDurableRuntime.deployStore(scope, store, "deploy"),
  ).rejects.toThrow("notation state deploy");
  await expect(
    NodeDurableRuntime.deployStore(
      scope,
      stateStore({ name, url: origin, token }),
      "state deploy",
    ),
  ).rejects.toThrow("pinned state store is disabled");
  expect(read).not.toHaveBeenCalled();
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
  const store = configuredStore();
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
  const store = configuredStore();
  await expect(store.check({ app: "other" })).rejects.toThrow("Unowned Worker");
  cloud.versions[0].bindings = [];
  await expect(store.check({ app })).rejects.toThrow("Invalid state bindings");
  cloud.versions.length = 0;
  await expect(store.check({ app })).rejects.toThrow("no deployment");
  expect(writes()).toEqual([]);
});
