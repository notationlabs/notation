import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { beforeEach, expect, it, vi } from "vitest";
import { stateStore } from "@notation/cloudflare/services";
import { secrets } from "@notation/std/stateless";
import { NodeDurableRuntime } from "@notation/core";
import { collectResourceGraph } from "@notation/resource";
import { statelessRun } from "@notation/reconciler";
import { calls } from "../mock-api";
import { deploy } from "../stateless/deploy";
import {
  fakeWorkers,
  name,
  origin,
  root,
  writes,
} from "../stateless/worker-cloud";

beforeEach(() => {
  execFileSync("git", ["init", "-q"], { cwd: root });
  writeFileSync(join(root, ".gitignore"), ".env*\n");
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
});

const secret = (path: string) =>
  new secrets.Dotenv("token", { config: { path, key: "STORE" } });
const saved = (path: string) => {
  const token = parseEnv(readFileSync(join(root, path), "utf8")).STORE;
  if (!token) throw new Error("Missing saved token");
  return token;
};
const provision = (path: string) =>
  deploy(() =>
    stateStore({ name, token: secret(path) }).declare({
      app: "shop",
    }),
  );
const viaCore = (path: string, url?: string) =>
  NodeDurableRuntime.deployStore(
    { app: "shop", stage: "prod" },
    stateStore({ name, url, token: secret(path) }),
    "state deploy",
  );

it("does not publish a multiline token saved by an earlier attempt", async () => {
  const cloud = fakeWorkers();
  cloud.failure = "reject version";
  writeFileSync(
    join(root, ".env"),
    'STORE="synthetic-first\nsynthetic-second"',
  );
  await expect(viaCore(".env")).rejects.toThrow("single line");
  expect(cloud.versions).toHaveLength(0);
  expect(writes()).toEqual(["POST"]);
});

it("attributes the token write to its own resource", async () => {
  fakeWorkers();
  const graph = await collectResourceGraph(
    () => stateStore({ name, token: secret(".env") }).declare({ app: "shop" }),
    { mode: "stateless" },
  );
  const emit = vi.fn();
  await statelessRun({ app: "shop", stage: "prod" }).deploy(
    graph.resources,
    emit,
  );
  expect(emit).toHaveBeenCalledWith(
    expect.objectContaining({
      resourceId: "std:dotenv:token",
      decision: "create",
    }),
  );
});

it.each([
  { url: origin, enabled: true, version: "earlier" },
  { url: origin, enabled: false, version: "v1" },
  { url: origin.replace("team", "other"), enabled: true, version: "v1" },
])("rejects a stale endpoint before writing: %o", async (observed) => {
  fakeWorkers();
  await provision(".env");
  calls.length = 0;
  await expect(
    deploy(() =>
      stateStore({ name, token: secret(".env") }).declare({
        app: "shop",
        expect: observed,
      }),
    ),
  ).rejects.toThrow("Worker deployment changed");
  expect(writes()).toEqual([]);
});

it("recovers the same attempt after losing the creation response", async () => {
  const cloud = fakeWorkers();
  cloud.interrupt = "worker";
  await provision(".env.a");
  expect(writes()).toEqual(["POST", "POST", "PATCH"]);
  expect(await cloud.accepts(saved(".env.a"))).toBe(true);
  calls.length = 0;
  await expect(viaCore(".env.b")).rejects.toThrow(/STORE is not set/);
  expect(existsSync(join(root, ".env.b"))).toBe(false);
  expect(writes()).toEqual([]);
});

it("rejects an unrelated shell before local or remote writes", async () => {
  const cloud = fakeWorkers();
  cloud.worker = { name, tags: ["notation:owner:shop"] };
  await expect(viaCore(".env")).rejects.toThrow(/outside this service/);
  expect(existsSync(join(root, ".env"))).toBe(false);
  expect(writes()).toEqual([]);
});

it("checks the pin and refuses repair of a different bundle", async () => {
  const cloud = fakeWorkers();
  await provision(".env.a");
  calls.length = 0;
  await expect(
    viaCore(".env.b", origin.replace("team", "other")),
  ).rejects.toThrow(/Refusing to replace/);
  cloud.worker!.subdomain = { enabled: false };
  cloud.versions[0].modules[0].content_base64 = "b2xk";
  await expect(viaCore(".env.a")).rejects.toThrow(/different Worker version/);
  expect(writes()).toEqual([]);
  expect(existsSync(join(root, ".env.b"))).toBe(false);
});

it("rejects the right class under the wrong binding before authentication", async () => {
  const cloud = fakeWorkers();
  await provision(".env.a");
  calls.length = 0;
  const binding = cloud.versions[0].bindings.find(
    (b) => (b as { name: string }).name === "STATE_DO",
  );
  Object.assign(binding as object, { name: "OTHER" });
  await expect(viaCore(".env.b")).rejects.toThrow(/Invalid Worker bindings/);
  expect(writes()).toEqual([]);
});

it("reuses the same loaded store descriptor across deployment attempts", async () => {
  const cloud = fakeWorkers();
  const store = stateStore({ name, token: secret(".env") });
  const run = () =>
    NodeDurableRuntime.deployStore(
      { app: "shop", stage: "prod" },
      store,
      "state deploy",
    );
  cloud.failure = "reject worker";
  await expect(run()).rejects.toThrow(/Denied/);
  await expect(run()).rejects.toThrow(/Denied/);
  expect(existsSync(join(root, ".env"))).toBe(false);
});

it("retries an empty Worker when the token could not be saved", async () => {
  const cloud = fakeWorkers();
  await expect(provision("tracked.env")).rejects.toThrow();
  expect(cloud.worker).toBeDefined();
  expect(cloud.versions).toHaveLength(0);
  expect(existsSync(join(root, "tracked.env"))).toBe(false);
  writeFileSync(join(root, ".gitignore"), "tracked.env\n");
  calls.length = 0;
  await provision("tracked.env");
  expect(writes()).toEqual(["POST", "PATCH"]);
  expect(await cloud.accepts(saved("tracked.env"))).toBe(true);
});

it("resumes publication with the saved token on a fresh retry", async () => {
  const cloud = fakeWorkers();
  cloud.failure = "before version";
  await expect(provision(".env.a")).rejects.toThrow();
  cloud.failure = "";
  expect(cloud.worker).toBeDefined();
  expect(cloud.versions).toHaveLength(0);
  const token = saved(".env.a");
  calls.length = 0;
  await provision(".env.a");
  expect(writes()).toEqual(["POST", "PATCH"]);
  expect(saved(".env.a")).toBe(token);
  expect(await cloud.accepts(token)).toBe(true);
});
