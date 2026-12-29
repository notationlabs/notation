import { readFileSync } from "node:fs";
import { stateStore } from "@notation/cloudflare/services";
import { NodeDurableRuntime } from "@notation/core";
import {
  collectResourceGraph,
  declareDetached,
  deployLookup,
  isCredentialSource,
  resolveOutputRefs,
} from "@notation/resource";
import { secrets, sources } from "@notation/std/stateless";
import { assert, expect, it, vi } from "vitest";
import { calls } from "../mock-api";
import { statelessRun } from "@notation/reconciler";
import { fakeWorkers, name, origin, writes } from "../stateless/worker-cloud";

const app = "shop";

function candidate() {
  return new sources.Env("token", { config: { key: "CANDIDATE" } });
}

async function observe(owner = app) {
  const endpoint = declareDetached(() =>
    stateStore({ name, token: candidate().credentials.value }).declare({
      app: owner,
    }),
  );
  return statelessRun({ app: owner, stage: "prod" }).read(name, () =>
    endpoint.read(),
  );
}

async function install(value: string) {
  vi.stubEnv("CANDIDATE", value);
  const token = declareDetached(candidate).credentials.value;
  const store = stateStore({ name, token });
  const scope = { app, stage: "prod" };
  const expect = (await observe()) ?? null;
  const run = statelessRun(scope);
  await run.credential(token);
  let endpoint!: ReturnType<typeof store.declare>;
  const graph = await collectResourceGraph(
    () => {
      endpoint = store.declare({ app, expect });
    },
    { mode: "stateless", scope },
  );
  await run.deploy(graph.resources);
  return endpoint;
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
  expect(await observe()).toBeUndefined();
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
  expect(await observe()).toEqual({
    url: origin,
    enabled: true,
    version: "v1",
  });
  await install(cloud.rotate.candidate);
  expect(writes()).toEqual([]);
  Object.assign(cloud.versions[0].modules[0] as object, {
    content_base64: "b2xk",
  });
  await install(cloud.rotate.candidate);
  expect(writes()).toEqual(["POST"]);
  expect(await cloud.accepts(cloud.install.candidate)).toBe(true);
  expect(await cloud.accepts(cloud.rotate.candidate)).toBe(false);
});

it("rejects a multiline token before creating a store", async () => {
  const cloud = fakeWorkers();
  cloud.failure = "reject version";
  vi.stubEnv("CANDIDATE", "synthetic-first\nsynthetic-second");
  const token = declareDetached(candidate).credentials.value;
  await expect(
    NodeDurableRuntime.deployStore(
      { app, stage: "prod" },
      stateStore({ name, token }),
      "state deploy",
    ),
  ).rejects.toThrow("single line");
  expect(writes()).toEqual([]);
});

it("finds no store for a plan, creates none, and fails if the lookup fails", async () => {
  const cloud = fakeWorkers();
  const token = declareDetached(candidate).credentials.value;
  const store = stateStore({ name, token });
  const find = () =>
    NodeDurableRuntime.findStore({ app, stage: "prod" }, store);

  expect(await find()).toBeUndefined();
  cloud.worker = { name, tags: ["notation:owner:shop"] };
  await expect(find()).rejects.toThrow("no deployment");
  expect(writes()).toEqual([]);
});

it("rejects a different workers.dev origin before writing", async () => {
  const cloud = fakeWorkers();
  await install(cloud.install.candidate);
  calls.length = 0;
  await expect(
    NodeDurableRuntime.deployStore(
      { app, stage: "prod" },
      stateStore({
        name,
        token: declareDetached(candidate).credentials.value,
        url: origin.replace("team", "other"),
      }),
      "state deploy",
    ),
  ).rejects.toThrow("does not match");
  expect(writes()).toEqual([]);
});

it("refuses to replace an existing token when its revision cannot be confirmed", async () => {
  const cloud = fakeWorkers();
  await install(cloud.install.candidate);
  calls.length = 0;
  Object.assign(cloud.versions[0], { annotations: {} });
  await expect(install(cloud.rotate.candidate)).rejects.toThrow(
    "Refusing to replace existing Worker secrets",
  );
  expect(writes()).toEqual([]);
});

it("does not claim an empty app Worker as an interrupted state store", async () => {
  const cloud = fakeWorkers();
  cloud.worker = { name, tags: ["notation:owner:shop"] };
  await expect(observe()).rejects.toThrow("no deployment");
  await expect(install(cloud.install.candidate)).rejects.toThrow(
    "outside this service",
  );
  expect(writes()).toEqual([]);
});

it("resumes an empty Worker after the visibility window", async () => {
  const cloud = fakeWorkers();
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
  cloud.failure = "before version";
  await expect(install(cloud.install.candidate)).rejects.toThrow();
  cloud.failure = "";
  calls.length = 0;
  cloud.versionsNotFound = true;
  cloud.throttleOnce.add(`GET /workers/${name}/versions`);
  expect(await observe()).toBeUndefined();
  expect(cloud.throttleOnce.size).toBe(0);
  expect(cloud.versionsNotFound).toBe(false);
  expect(writes()).toEqual([]);
  const start = Date.now();
  await install(cloud.install.candidate);
  expect(Date.now() - start).toBeGreaterThanOrEqual(20000);
  expect(writes()).toEqual(["POST", "PATCH"]);
  expect(await cloud.accepts(cloud.install.candidate)).toBe(true);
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
  expect(await observe()).toEqual({
    url: origin,
    enabled: false,
    version: "v1",
  });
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
  expect(await observe()).toEqual({
    url: origin,
    enabled: false,
    version: "v1",
  });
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
  expect(writes()).toEqual([]);
  await install(cloud.install.candidate);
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
  await expect(install(cloud.install.candidate)).rejects.toThrow(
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
  cloud.omitModules = true;
  cloud.worker!.subdomain!.previews_enabled = true;
  expect(await observe()).toEqual({
    url: origin,
    enabled: true,
    version: "v1",
  });
  expect(cloud.throttleOnce.size).toBe(0);
  expect(writes()).toEqual([]);
});

it("does not treat a different owner, missing bindings or an enabled Worker with no deployment as absent", async () => {
  const cloud = fakeWorkers();
  await install(cloud.install.candidate);
  calls.length = 0;
  await expect(observe("other")).rejects.toThrow("Unowned Worker");
  cloud.versions[0].bindings = [];
  await expect(observe()).rejects.toThrow("Invalid Worker bindings");
  cloud.versions.length = 0;
  await expect(observe()).rejects.toThrow("no deployment");
  expect(writes()).toEqual([]);
});
