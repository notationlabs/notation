import { execFile, execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv, promisify } from "node:util";
import { afterAll, beforeAll, expect, inject, test } from "vitest";
import { Coordinator, token } from "./helpers/coordinator";
import { small } from "./helpers/sleep";
import { Project } from "./helpers/project";
import { engines, using, type Engine } from "./helpers/checks";
import { Orders } from "./helpers/orders";

const name = "inventory-state";
const url = "https://inventory-state.team.workers.dev";
const app = "managed only-store";
const env = { NOTATION_TYPESCRIPT_CLI: "" };
const state = ["state", "deploy", "--live", "--json"];
let coordinator: Coordinator;
beforeAll(async () => {
  coordinator = await Coordinator.start();
});
afterAll(() => coordinator[Symbol.asyncDispose]());

async function projectWithStore() {
  const project = await Project.create(coordinator);
  project.serveStore(name);
  return project;
}

test("a local copy stops deploy before it creates a managed store", async () => {
  await using project = await projectWithStore();
  const deploy = ["deploy", "--live", "--no-compile", "--yes"];
  await project.ok(deploy, { env: { INVENTORY: small } });
  project.cloud.resetRequests();
  const result = await project.run(deploy, { app, env });
  expect(result.code, result.stderr).toBe(2);
  expect(result.stderr).toContain("local database");
  expect(project.cloud.writes).toEqual([]);
  expect(project.cloud.workers.has(name)).toBe(false);
});

async function install(project: Project, engine: Engine) {
  if (engine === "blood") {
    return project.ok(state, { app, env });
  }
  return promisify(execFile)(
    inject("typescriptCli"),
    [
      "state",
      "deploy",
      "--json",
      "--app",
      "inventory",
      "--stage",
      "dev",
      "--blood-state",
      JSON.stringify({ name, url: "", token: { Env: { 0: "STATE_TOKEN" } } }),
    ],
    { cwd: project.dir, env: project.env() },
  );
}

test.each(engines)(
  "both engines agree on the coordinator starting with %s",
  async (first) => {
    await using project = await projectWithStore();
    const { cloud } = project;
    const other = first === "blood" ? "typescript" : "blood";
    expect(JSON.parse((await install(project, first)).stdout)).toEqual({ url });
    const worker = cloud.workers.get(name)!;
    expect(worker.subdomain).toMatchObject({
      enabled: true,
      previews_enabled: false,
    });
    expect(worker.tags).toEqual(
      expect.arrayContaining([
        "notation:owner:inventory",
        "notation:service:state-store",
      ]),
    );
    expect(worker.version!.modules[0].name).toBe("runtime.mjs");
    const version = worker.version!.id;
    expect(cloud.workerSecrets.get(version)?.get("STATE_TOKEN")).toBe(token);
    cloud.resetRequests();
    expect(JSON.parse((await install(project, other)).stdout)).toEqual({ url });
    expect(cloud.writes).toEqual([]);
    expect(worker.version!.id).toBe(version);
  },
);

test("upgrade a store that refuses deploy without losing records or the token", async () => {
  await using project = await projectWithStore();
  const { cloud } = project;
  await project.ok(["deploy", "--live", "--no-compile"], {
    app: "managed " + small,
    env,
  });
  const before = project.records();
  expect(before.length).toBeGreaterThan(0);
  const worker = cloud.workers.get(name)!;
  const original = worker.version!.id;
  worker.version!.modules[0].content_base64 = "b2xk";
  cloud.resetRequests();
  const blocked = await project.run(["deploy", "--live", "--no-compile"], {
    app,
    env,
  });
  expect(blocked.code).toBe(2);
  expect(blocked.stderr).toMatch(/too old.*notation state deploy --live/);
  expect(cloud.writes).toEqual([]);
  const pinned = app + " url=" + url;
  const wrong = await project.run(state, {
    app: pinned,
    env: { ...env, STATE_TOKEN: "rejected" },
  });
  expect(wrong.code).toBe(2);
  expect(wrong.stderr).toContain("refused the token");
  expect(wrong.stderr).not.toContain("rejected");
  expect(cloud.writes).toEqual([]);
  expect(
    JSON.parse((await project.ok(state, { app: pinned, env })).stdout),
  ).toEqual({ url });
  expect(cloud.writes).toHaveLength(1);
  expect(worker.version!.id).not.toBe(original);
  expect(cloud.workerSecrets.get(worker.version!.id)?.get("STATE_TOKEN")).toBe(
    token,
  );
  expect(project.records()).toEqual(before);
  cloud.resetRequests();
  await project.ok(["plan", "--live"], {
    app: "managed " + small + " url=" + url,
    env,
  });
  expect(cloud.requests.every((r) => !r.name.includes("/workers/"))).toBe(true);
});

test("a new project needs Git before saving its first state token", async () => {
  await using project = await projectWithStore();
  await project.write(".gitignore", ".env\n");
  const options = { app: app + " state-token=generate", env };
  const first = await project.run(state, options);
  expect(first.code).toBe(1);
  expect(first.stderr).toContain("git check-ignore -- '.env'");
  expect(first.stderr).toContain("git init");
  expect(first.stderr).not.toContain("restore its token");
  expect(project.cloud.workers.get(name)?.version).toBeUndefined();
  execFileSync("git", ["init", "-q"], { cwd: project.dir });
  // Git refused the first token after the Worker was created. Run every
  // visibility check for that empty Worker without sleeping between reads.
  await project.write("clock", "0 0");
  await project.write("clock.skip-sleeps", "");
  project.cloud.resetRequests();
  const retry = await project.ok(state, {
    ...options,
    clock: join(project.dir, "clock"),
  });
  const upload = project.cloud.requests.findIndex(
    ({ writes, name }) => writes && name.endsWith("/versions"),
  );
  expect(upload, "missing coordinator upload").toBeGreaterThan(0);
  const reads = project.cloud.requests.slice(0, upload);
  // One initial read and 20 retries, before the final ownership checks.
  for (const list of ["deployments", "versions"]) {
    const probes = reads.filter(({ name }) => name.endsWith("/" + list));
    expect(probes.length, list).toBeGreaterThanOrEqual(21);
  }
  expect(JSON.parse(retry.stdout)).toEqual({ url });
});

test("generate once and never replace a missing or rejected token", async () => {
  await using project = await projectWithStore();
  execFileSync("git", ["init", "-q"], { cwd: project.dir });
  await project.write(".gitignore", ".env\n");
  const options = { app: app + " state-token=generate", env };
  const first = await project.ok(state, options);
  const file = join(project.dir, ".env");
  const saved = parseEnv(await readFile(file, "utf8")).TOKEN!;
  expect(saved).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(first)).not.toContain(saved);
  const { cloud } = project;
  const version = cloud.workers.get(name)!.version!;
  expect(cloud.workerSecrets.get(version.id)?.get("STATE_TOKEN")).toBe(saved);
  cloud.resetRequests();
  await project.ok(state, options);
  for (const contents of ["", "TOKEN=incorrect\n"]) {
    await writeFile(file, contents);
    const result = await project.run(state, options);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(".env");
    expect(result.stderr).not.toContain("incorrect");
    expect(await readFile(file, "utf8")).toBe(contents);
    expect(cloud.writes).toEqual([]);
  }
});

test("pinned missing, moved or disabled stores fail before writes", async () => {
  await using project = await projectWithStore();
  const pinned = { app: app + " url=" + url, env };
  const { cloud } = project;
  expect((await project.run(state, pinned)).code).toBe(2);
  expect(cloud.writes).toEqual([]);
  await install(project, "blood");
  cloud.resetRequests();
  const moved = await project.run(state, {
    app: app + " url=https://different.test",
    env,
  });
  expect(moved.code).toBe(2);
  expect(moved.stderr).toContain("pinned URL");
  const worker = cloud.workers.get(name)!;
  worker.subdomain!.enabled = false;
  expect((await project.run(state, pinned)).code).toBe(2);
  const deploy = await project.run(["deploy", "--live", "--no-compile"], {
    app,
    env,
  });
  expect(deploy.code).toBe(2);
  expect(deploy.stderr).toContain("state deploy --live");
  const part = worker.version!.modules[0];
  const bytes = part.content_base64;
  part.content_base64 = "b2xk";
  expect((await project.run(state, { app, env })).code).toBe(2);
  expect(cloud.writes).toEqual([]);
  part.content_base64 = bytes;
  await install(project, "blood");
  expect(cloud.writes).toHaveLength(1);
  expect(worker.subdomain!.enabled).toBe(true);
});

test("another publisher wins after authentication but before final confirmation", async () => {
  await using project = await projectWithStore();
  const { cloud } = project;
  project.shared!.proxy.afterRecords = () => {
    const worker = cloud.workers.get(name)!;
    worker.version!.id = "winner";
    cloud.workerSecrets.set(
      "winner",
      new Map([["STATE_TOKEN", "winner-secret"]]),
    );
  };
  const loser = await project.run(state, { app, env });
  expect(loser.code).toBe(1);
  expect(loser.stdout).not.toContain(url);
  expect(loser.stderr).toContain("inventory-state");
  expect(loser.stderr).toContain(
    "restore its token in environment variable 'STATE_TOKEN'",
  );
  expect(loser.stderr).toContain("Do not delete");
  expect(loser.stderr).not.toContain("winner-secret");
  expect(cloud.writes.filter((w) => w.endsWith("/versions"))).toHaveLength(1);
});

test("refuse a missing or mismatched coordinator before contacting Cloudflare", async () => {
  await using project = await projectWithStore();
  const notation = join(project.dir, "notation");
  const file = join(project.dir, "notation-coordinator.mjs");
  await copyFile(inject("notation"), notation);
  for (const error of ["could not read", "does not match"]) {
    if (error === "does not match") {
      await writeFile(file, "other release");
    }
    const result = promisify(execFile)(notation, state, {
      cwd: project.dir,
      env: project.env({ app, env }),
    });
    await expect(result).rejects.toMatchObject({
      code: 2,
      stderr: expect.stringContaining(error),
    });
    await expect(result).rejects.toMatchObject({
      stderr: expect.stringContaining(file),
    });
    expect(project.cloud.requests).toEqual([]);
  }
});

test("a live plan says that the store is missing, and a deploy shows the URL to pin", async () => {
  await using project = await projectWithStore();
  const plan = await project.ok(["plan", "--live"], { app, env });
  expect(plan.stdout).toContain(`The state store ${name} doesn't exist yet`);
  expect(project.cloud.writes).toEqual([]);
  const result = await project.ok(["state", "deploy", "--live", "--pretty"], {
    app,
    env,
  });
  expect(result.stdout).toContain(`Checking state Worker '${name}'`);
  expect(result.stdout).toContain('Add url: "' + url + '"');
  expect(result.stdout).not.toContain(token);
});

const createdStore = `already created the state store ${name}`;

test.each(engines)(
  "a deploy that creates the store and then stops exits with 1, with %s",
  async (engine) => {
    await using project = await projectWithStore();
    // No instance has this hash, so the review of the plan fails.
    const deploy = [
      ...["deploy", "--live", "--no-compile", "--yes"],
      ...["--replace", "cloudflare:queue:mail@00000000", ...using(engine)],
    ];
    const options = {
      app: "managed " + small,
      ...(engine === "blood" && { env }),
    };
    const first = await project.run(deploy, options);
    expect(project.cloud.workers.has(name), first.stderr).toBe(true);
    expect(project.cloud.queues.size).toBe(0);
    expect(first.code, first.stderr).toBe(1);
    expect(first.stderr).toContain(createdStore);
    expect(first.stderr).not.toContain("  Nothing was changed");

    // The store is there now, so the same stop changes nothing.
    project.cloud.resetRequests();
    const second = await project.run(deploy, options);
    expect(second.code, second.stderr).toBe(2);
    expect(second.stderr).not.toContain(createdStore);
    expect(project.cloud.writes).toEqual([]);
  },
);

test.each(engines)(
  "a TypeScript app that creates its store and then stops exits with 1, with %s",
  async (engine) => {
    await using orders = await Orders.create(coordinator);
    const { project } = orders;
    project.serveStore(name);
    await project.write(
      "notation.config.ts",
      `import { defineConfig } from "@notation/core/config";
import { stateStore } from "@notation/cloudflare/services";
import { sources } from "@notation/std/stateless";
const { credentials } = new sources.Env("state", { config: { key: "STATE_TOKEN" } });
export default defineConfig({
  app: "inventory",
  entry: "infra/main.ts",
  state: stateStore({ name: "${name}", token: credentials.value }),
  defaultStage: "dev",
});
`,
    );
    const replace = ["--replace", "cloudflare:queue:mail@00000000"];
    const first = await orders.run(engine, ["deploy", ...replace]);
    expect(project.cloud.workers.has(name), first.stderr).toBe(true);
    expect(first.code, first.stderr).toBe(1);
    expect(first.stderr).toContain(createdStore);
    const second = await orders.run(engine, ["deploy", ...replace]);
    expect(second.code, second.stderr).toBe(2);
    expect(second.stderr).not.toContain(createdStore);
  },
);

test("a concurrent change to the saved token invalidates the confirmation", async () => {
  await using project = await projectWithStore();
  execFileSync("git", ["init", "-q"], { cwd: project.dir });
  await project.write(".gitignore", ".env\n");
  project.shared!.proxy.afterRecords = () => {
    writeFileSync(join(project.dir, ".env"), "TOKEN=other-copy\n");
  };
  const loser = await project.run(state, {
    app: app + " state-token=generate",
    env,
  });
  expect(loser.code).toBe(1);
  expect(loser.stderr).toContain("saved token changed");
  expect(loser.stderr).toContain(".env");
  expect(loser.stderr).not.toContain("other-copy");
  expect(loser.stdout).not.toContain(url);
});
