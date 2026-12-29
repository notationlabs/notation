import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scrubSecretValues } from "@notation/utils";
import { sources } from "@notation/std/stateless";
import { stateCoordinator } from "src/stateless";
import { deploy as deployGraph } from "./deploy";
import { interruptEachRequest } from "./interruptions";
import { calls } from "../mock-api";
import {
  bundle,
  fakeWorkers,
  name,
  origin,
  root,
  writes,
} from "./worker-cloud";

const split = [
  { version_id: "v1", percentage: 20 },
  { version_id: "v2", percentage: 80 },
];

function deployCoordinator(
  revision: string,
  value?: string,
  file = "index.mjs",
) {
  vi.stubEnv("CANDIDATE", value);
  return deployGraph(() =>
    stateCoordinator("api", {
      name,
      owner: "shop",
      bundle: file,
      token: new sources.Env("token", {
        config: { key: "CANDIDATE", version: revision },
      }).credentials.value,
    }),
  );
}

it.each([
  ["install", ["POST", "POST", "PATCH"], 1],
  ["resume", ["POST", "PATCH"], 1],
  ["upgrade", ["POST"], 2],
  ["rotate", ["POST"], 2],
  ["repair settings", ["PATCH", "PATCH"], 1],
] as const)(
  "recovers a coordinator %s at every HTTP boundary",
  async (operation, mutations, versions) => {
    vi.useFakeTimers();
    vi.setTimerTickMode("nextTimerAsync");
    const install = operation === "install" || operation === "resume";
    const rotate = operation === "rotate";
    await interruptEachRequest(async () => {
      const cloud = fakeWorkers();
      bundle(1);
      const first = cloud.install.candidate;
      const second = cloud.rotate.candidate;

      if (operation === "resume") {
        cloud.interrupt = "worker";
        await expect(deployCoordinator("r1", first)).rejects.toThrow();
        cloud.interrupt = "";
        expect(cloud.worker?.name).toBe(name);
        expect(cloud.versions).toHaveLength(0);
      }

      if (!install) {
        await deployCoordinator("r1", first);
        cloud.data.get("State")!.set("checkpoint", "keep");
      }

      if (operation === "upgrade") bundle(2);

      if (operation === "repair settings") {
        cloud.worker!.logpush = true;
        cloud.worker!.subdomain!.previews_enabled = true;
      }

      return {
        deploy: () =>
          deployCoordinator(
            rotate ? "r2" : "r1",
            rotate ? second : install ? first : undefined,
          ),
        async verify() {
          expect(cloud.worker?.subdomain).toMatchObject({
            enabled: true,
            previews_enabled: false,
          });
          expect(cloud.worker?.logpush).toBe(false);
          expect(cloud.versions).toHaveLength(versions);
          expect(cloud.versions.at(-1)?.modules).toMatchObject([
            {
              content_base64: readFileSync(join(root, "index.mjs"), "base64"),
            },
          ]);
          expect(await cloud.accepts(first)).toBe(!rotate);
          expect(await cloud.accepts(second)).toBe(rotate);

          if (!install) {
            expect(cloud.data.get("State")?.get("checkpoint")).toBe("keep");
          }
        },
      };
    }, mutations);
  },
  // Each request is interrupted twice, and every time three deploys run. It
  // takes 2 seconds on an idle machine, and longer beside other suites.
  30_000,
);

it("keeps the committed value when a retry supplies a different value for the same revision", async () => {
  const cloud = fakeWorkers();
  await deployCoordinator("r1", cloud.install.candidate);
  cloud.interrupt = "version";
  await expect(
    deployCoordinator("r2", cloud.rotate.candidate),
  ).rejects.toThrow();
  cloud.interrupt = "";
  calls.length = 0;
  const other = randomUUID();
  await deployCoordinator("r2", other);
  expect(writes()).toEqual([]);
  bundle(2);
  await deployCoordinator("r2", other);
  expect(writes()).toEqual(["POST"]);
  expect(await cloud.accepts(cloud.rotate.candidate)).toBe(true);
  expect(await cloud.accepts(other)).toBe(false);
});

it("preserves the rotated value when both lists still show the previous version", async () => {
  const cloud = fakeWorkers();
  await deployCoordinator("r1", cloud.install.candidate);
  cloud.data.get("State")!.set("checkpoint", "keep");
  cloud.interrupt = "version";
  await expect(
    deployCoordinator("r2", cloud.rotate.candidate),
  ).rejects.toThrow();
  cloud.interrupt = "";
  cloud.lag.versions = cloud.lag.deployments = 2;
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
  calls.length = 0;
  await deployCoordinator("r2", cloud.rotate.candidate);
  expect([[], ["POST"]]).toContainEqual(writes());
  expect(await cloud.accepts(cloud.rotate.candidate)).toBe(true);
  expect(await cloud.accepts(cloud.install.candidate)).toBe(false);
  expect(cloud.data.get("State")?.get("checkpoint")).toBe("keep");
  calls.length = 0;
  await deployCoordinator("r2");
  expect(writes()).toEqual([]);
});

it.each(["versions", "deployments"] as const)(
  "recovers a lost rotation reply while %s lag and reads are throttled",
  async (lag) => {
    const cloud = fakeWorkers();
    await deployCoordinator("r1", cloud.install.candidate);
    cloud.data.get("State")!.set("checkpoint", "keep");
    cloud.interrupt = "version";
    await expect(
      deployCoordinator("r2", cloud.rotate.candidate),
    ).rejects.toThrow();
    expect(await cloud.accepts(cloud.rotate.candidate)).toBe(true);
    cloud.interrupt = "";
    cloud.lag[lag] = 3;
    cloud.lag.version = 2;
    cloud.throttleOnce.add(`GET /workers/${name}/versions/v2`);
    calls.length = 0;
    vi.useFakeTimers();
    vi.setTimerTickMode("nextTimerAsync");
    await deployCoordinator("r2");
    expect(cloud.throttleOnce.size).toBe(0);
    expect(writes()).toEqual([]);
    expect(cloud.versions).toHaveLength(2);
    expect(await cloud.accepts(cloud.install.candidate)).toBe(false);
    expect(cloud.data.get("State")?.get("checkpoint")).toBe("keep");
  },
);

it.each([
  ["missing owner", "Unowned Worker"],
  ["conflicting owner", "Unowned Worker"],
  ["split", "gradual rollout"],
  ["incomplete", "Incomplete traffic"],
  ["missing code", "Unexpected bundle"],
  ["added class", "Refusing to replace Durable Object exports"],
  ["missing namespace", "Unexpected Durable Object namespace"],
  ["rollback", "newest upload"],
])(
  "refuses a coordinator upgrade before any writes: %s",
  async (drift, reason) => {
    const cloud = fakeWorkers();
    await deployCoordinator("r1", cloud.install.candidate);
    bundle(2);
    await deployCoordinator("r1");
    bundle(3);
    cloud.worker!.logpush = true;

    if (drift === "missing owner") cloud.worker!.tags = [];

    if (drift === "conflicting owner") {
      cloud.worker!.tags!.push("notation:owner:other");
    }

    if (drift === "split") cloud.traffic = split;

    if (drift === "incomplete") cloud.traffic = [split[1]];

    if (drift === "missing code") cloud.omitModules = true;

    if (drift === "added class") {
      cloud.versions[1].exports.Other = { storage: "sqlite" };
    }

    if (drift === "missing namespace") cloud.namespace = "";

    if (drift === "rollback") {
      cloud.traffic = [{ version_id: "v1", percentage: 100 }];
    }

    calls.length = 0;
    vi.useFakeTimers();
    vi.setTimerTickMode("nextTimerAsync");
    await expect(deployCoordinator("r1")).rejects.toThrow(reason);
    expect(writes()).toEqual([]);
  },
);

it("checks the secret before creating a Worker", async () => {
  fakeWorkers();
  await expect(deployCoordinator("r1", "   ")).rejects.toThrow("STATE_TOKEN");
  expect(writes()).toEqual([]);
});

it("inherits the secret on a module rename and rotates only on a new revision", async () => {
  const cloud = fakeWorkers();
  expect(
    (await deployCoordinator("r1", cloud.install.candidate)).output.Url,
  ).toBe(origin);
  expect(scrubSecretValues(cloud.install.candidate)).toBe("<hidden>");
  cloud.worker!.subdomain = { enabled: true, previews_enabled: true };
  renameSync(join(root, "index.mjs"), join(root, "new.mjs"));
  await deployCoordinator("r1", undefined, "new.mjs");
  expect(cloud.versions).toHaveLength(2);
  expect(await cloud.accepts(cloud.install.candidate)).toBe(true);
  expect(cloud.worker!.subdomain?.previews_enabled).toBe(false);
  await deployCoordinator("r2", cloud.rotate.candidate, "new.mjs");
  await deployCoordinator("r2", undefined, "new.mjs");
  expect(await cloud.accepts(cloud.rotate.candidate)).toBe(true);
  expect(await cloud.accepts(cloud.install.candidate)).toBe(false);
  expect(cloud.versions).toHaveLength(3);
  cloud.interrupt = "replace";
  bundle(2);
  await expect(deployCoordinator("r2")).rejects.toThrow("namespace changed");
});

async function freshProcess(
  intent: {
    name: string;
    revision: string;
    candidate?: string;
  },
  crashAfter?: number,
) {
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, "restart.ts")],
    {
      cwd: join(import.meta.dirname, "../.."),
      env: {
        PATH: process.env.PATH,
        CLOUDFLARE_ACCOUNT_ID: "acc",
        CLOUDFLARE_API_TOKEN: "mock",
      },
      stdio: ["pipe", "pipe", "inherit"],
    },
  );
  const closed = once(child, "close");
  child.stdin.write(
    JSON.stringify({
      config: join(root, "notation.config.ts"),
      intent,
      crashAfter,
    }) + "\n",
  );

  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const { url, ...init } = JSON.parse(line);
      const response = await fetch(url, init);
      child.stdin.write(
        JSON.stringify({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: await response.text(),
        }) + "\n",
      );
    }
  } finally {
    child.stdin.end();
  }

  expect((await closed)[0]).toBe(crashAfter ? 42 : 0);
}

it("stateless Worker deployments finish installation and rotation in new processes without the published values", async () => {
  const cloud = fakeWorkers();
  const worker = { name, revision: "r1" };
  await freshProcess({ ...worker, candidate: cloud.install.candidate }, 2);
  expect(cloud.worker?.subdomain?.enabled).not.toBe(true);
  cloud.data.get("State")!.set("checkpoint", "keep");
  cloud.lag.deployments = 1;
  await freshProcess(worker);
  expect(cloud.worker?.subdomain).toMatchObject({
    enabled: true,
    previews_enabled: false,
  });
  expect(writes()).toEqual(["POST", "POST", "PATCH"]);
  calls.length = 0;
  const rotation = { ...worker, revision: "r2" };
  await freshProcess({ ...rotation, candidate: cloud.rotate.candidate }, 1);
  await freshProcess(rotation);
  expect(writes()).toEqual(["POST"]);
  expect(await cloud.accepts(cloud.install.candidate)).toBe(false);
  expect(await cloud.accepts(cloud.rotate.candidate)).toBe(true);
  expect(cloud.data.get("State")?.get("checkpoint")).toBe("keep");
}, 15000);
