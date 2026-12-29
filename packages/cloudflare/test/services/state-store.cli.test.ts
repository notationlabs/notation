import { execFile, execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { parseEnv, promisify } from "node:util";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { expect, it, onTestFinished } from "vitest";
import { calls } from "../mock-api";
import {
  fakeWorkers,
  name,
  origin,
  root,
  writes,
} from "../stateless/worker-cloud";

async function setup() {
  const cloud = fakeWorkers();
  const pkg = join(import.meta.dirname, "../..");
  const cli = join(pkg, "node_modules/@notation/cli/dist/index.js");
  const config = join(root, "notation.config.ts");
  const file = join(root, ".env");
  execFileSync("git", ["init", "-q"], { cwd: root });
  writeFileSync(join(root, ".gitignore"), ".env\n");

  const configWith = (
    source: string,
  ) => `import { defineConfig } from "@notation/core/config";
    import { stateStore } from "@notation/cloudflare/services";
    import { secrets, sources } from "@notation/std/stateless";
    const token = ${source};
    export default defineConfig({ app: "shop", defaultStage: "prod", entry: "infra/main.ts",
      state: stateStore({ token, name: "${name}" }) });`;
  const code = configWith(
    'new secrets.Dotenv("state", { config: { path: ".env", key: "NOTATION_STATE_TOKEN" } })',
  );
  const custom = configWith(
    'new sources.Dotenv("state", { config: { path: ".private", key: "STORE" } }).credentials.value',
  );
  const pin = (source: string) =>
    source.replace(`name: "${name}"`, `name: "${name}", url: "${origin}"`);

  mkdirSync(join(root, "node_modules/@notation"), { recursive: true });
  for (const dep of ["core", "cloudflare", "std"]) {
    symlinkSync(
      join(pkg, "..", dep),
      join(root, "node_modules/@notation", dep),
      "dir",
    );
  }
  writeFileSync(config, code);
  writeFileSync(join(root, "package.json"), "{}");
  mkdirSync(join(root, "infra"));
  writeFileSync(
    join(root, "infra/main.ts"),
    `import { fs } from "@notation/std/resources";
    if (process.env.STORE || process.env.NOTATION_STATE_TOKEN) throw new Error("Credential escaped into environment");
    new fs.File("manifest", { config: { filePath: "package.json" } });`,
  );
  let worker: Miniflare | undefined;
  let serving: string | undefined;
  const route = join(root, "route");
  const api = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const reply = await fetch(`https://api.cloudflare.com${request.url}`, {
      method: request.method,
      body: body || undefined,
    });
    const version = cloud.deployed();
    const module = version?.modules[0].content_base64;
    if (!version) {
      rmSync(route, { force: true });
      serving = undefined;
    } else if (module && serving !== module) {
      const options = convertV4MiniflareOptions({
        modules: true,
        host: "127.0.0.1",
        compatibilityDate: "2026-10-12",
        compatibilityFlags: ["nodejs_compat"],
        script: Buffer.from(module, "base64").toString(),
        durableObjects: { STATE_DO: { className: "State", useSQLite: true } },
        bindings: { STATE_TOKEN: version.token, VERSION: { id: version.id } },
      });
      if (worker) await worker.setOptions(options);
      else worker = new Miniflare(options);
      writeFileSync(route, (await worker.ready).host);
      serving = module;
    }
    // state-store.test.ts checks the full visibility window. Here the
    // interrupted upload left an empty Worker and cannot become visible.
    if (
      cloud.worker &&
      !cloud.versions.length &&
      request.url?.endsWith("/versions") &&
      request.method === "GET"
    ) {
      response.setHeader("x-empty-worker", "true");
    }
    response.writeHead(reply.status, { "content-type": "application/json" });
    response.end(await reply.text());
  });

  onTestFinished(async () => {
    api.close();
    await worker?.dispose();
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  const address = api.address();

  if (!address || typeof address === "string") {
    throw new Error("No API address");
  }

  writeFileSync(
    join(root, "local.mjs"),
    `
      import { readFileSync } from 'node:fs';
      const request = globalThis.fetch;
      const now = Date.now;
      let elapsed = 0;
      globalThis.fetch = async (url, init) => {
        if (String(url).startsWith('${new URL(origin).origin}/shop%3Aprod')) return request(String(url).replace('${new URL(origin).origin}', 'http://' + readFileSync('route', 'utf8')), init);
        if (!String(url).startsWith('https://api.cloudflare.com/')) throw new Error('Unexpected fetch');
        const reply = await request(String(url).replace('https://api.cloudflare.com/', 'http://127.0.0.1:${address.port}/'), init);
        if (reply.headers.has('x-empty-worker')) {
          elapsed += 20_000;
          Date.now = () => now() + elapsed;
        }
        return reply;
      };
      let failOnce = process.env.FAIL_TOKEN_CHECK;
      globalThis.WebSocket = class extends WebSocket {
        constructor(url, options) {
          if (!url.startsWith('wss://${new URL(origin).host}/shop%3Aprod')) throw new Error('Unexpected store');
          if (failOnce && !url.endsWith("/locked")) {
            failOnce = false;
            throw new Error("temporary handshake failure");
          }
          super(url.replace('wss://${new URL(origin).host}', 'ws://' + readFileSync('route', 'utf8')), options);
        }
      };`,
  );
  const run = (args: string[], provider = false, failTokenCheck = false) =>
    promisify(execFile)(
      process.execPath,
      [
        "--import",
        "./local.mjs",
        cli,
        ...args,
        ...(args[0] === "watch" || args[1] === "access" ? [] : ["--json"]),
      ],
      {
        cwd: root,
        timeout: 35000,
        env: {
          PATH: process.env.PATH,
          NODE_COMPILE_CACHE: join(root, ".node-cache"),
          ...(failTokenCheck && { FAIL_TOKEN_CHECK: "once" }),
          ...(provider && {
            CLOUDFLARE_ACCOUNT_ID: "acc",
            CLOUDFLARE_API_TOKEN: "mock",
          }),
        },
      },
    )
      .catch((error) => {
        // The CLI reports a failed deploy in its JSON stream on stdout.
        throw new Error([error.message, error.stdout].join("\n"), {
          cause: error,
        });
      })
      .finally(() => {
        expect(
          existsSync(join(root, ".notation/workflows.db")),
          `notation ${args.join(" ")} created a local database for shared state`,
        ).toBe(false);
      });

  return { cloud, config, file, code, custom, pin, run };
}

const events = (stdout: string) =>
  stdout
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));

async function deployed() {
  const store = await setup();
  await store.run(["deploy"], true);
  const token = parseEnv(readFileSync(store.file, "utf8")).NOTATION_STATE_TOKEN;
  expect(token).toBeTruthy();
  calls.length = 0;
  return { ...store, token };
}

it("refuses an unconfigured store, a missing pinned store and a missing custom token", async () => {
  const { config, file, code, custom, pin, run } = await setup();
  const preview = await run(["plan"], true);
  const planned = events(preview.stdout);
  expect(planned).toContainEqual(
    expect.objectContaining({
      event: "plan.resource",
      id: "std:file:manifest",
      decision: "create",
    }),
  );
  expect(planned.at(-1)).toMatchObject({
    event: "plan.finished",
    missingStore: name,
  });
  expect(writes()).toEqual([]);
  expect(existsSync(file)).toBe(false);
  calls.length = 0;
  await expect(run(["watch"])).rejects.toThrow(/notation state deploy/);
  expect(calls).toHaveLength(0);
  writeFileSync(config, pin(code));
  await expect(run(["state", "deploy"], true)).rejects.toThrow(
    /Refusing to replace/,
  );
  expect(writes()).toEqual([]);
  expect(existsSync(file)).toBe(false);
  writeFileSync(config, custom);
  writeFileSync(join(root, ".env"), "NOTATION_STATE_TOKEN=wrong-default");
  await expect(run(["deploy"], true)).rejects.toThrow(/STORE is not set/);
  expect(writes()).toEqual([]);
  expect(readFileSync(config, "utf8")).toBe(custom);
}, 60000);

it("resumes a failed upload with the saved token and plans without Cloudflare access", async () => {
  const { cloud, config, file, code, pin, run } = await setup();

  cloud.failure = "reject worker";
  await expect(run(["deploy"], true)).rejects.toThrow(/Denied/);
  expect(readFileSync(config, "utf8")).toBe(code);
  expect(existsSync(file)).toBe(false);
  cloud.failure = "reject version";
  await expect(run(["deploy"], true)).rejects.toThrow(/Upload denied/);
  expect(cloud.worker).toBeDefined();
  expect(cloud.versions).toHaveLength(0);
  const candidate = readFileSync(file, "utf8");
  cloud.failure = "";
  calls.length = 0;
  const first = await run(["deploy"], true);
  const saved = readFileSync(file, "utf8");
  expect(saved === candidate, "retry replaced the saved state token").toBe(
    true,
  );
  expect(writes()).toEqual(["POST", "PATCH"]);
  const token = parseEnv(saved).NOTATION_STATE_TOKEN;

  if (!token || !/^[0-9a-f]{64}$/.test(token)) {
    throw new Error("Expected a generated 32-byte state token");
  }

  expect(first.stdout + first.stderr).not.toContain(token);
  expect(await cloud.accepts(token)).toBe(true);
  expect(readFileSync(config, "utf8")).toBe(pin(code));
  calls.length = 0;
  const plan = await run(["plan"]);
  expect(
    events(plan.stdout).filter(({ event }) => event === "plan.resource"),
  ).toMatchObject([{ id: "std:file:manifest", decision: "noop" }]);
  expect(calls).toHaveLength(0);

  rmSync(file);
  await expect(run(["deploy"])).rejects.toThrow(
    /NOTATION_STATE_TOKEN is not set/,
  );
  writeFileSync(config, code);
  await expect(run(["state", "deploy"], true)).rejects.toThrow(
    /NOTATION_STATE_TOKEN is not set/,
  );
  expect(existsSync(file)).toBe(false);
  expect(writes()).toEqual([]);
}, 60000);

it("reads the saved token in a new process and repairs only the disabled route", async () => {
  const { cloud, config, code, custom, pin, run, token } = await deployed();
  writeFileSync(config, code);
  const access = await run(
    [
      "state",
      "access",
      "--app",
      "shop",
      "--stage",
      "prod",
      "--store",
      name,
      "--deploy",
    ],
    true,
  );
  expect(JSON.parse(access.stdout)).toEqual({ url: origin, token });
  expect(access.stderr).not.toContain(token);
  expect(writes()).toEqual([]);
  calls.length = 0;
  writeFileSync(config, pin(custom));
  writeFileSync(join(root, ".private"), `STORE=${token}`);
  await run(["deploy"]);
  expect(calls).toHaveLength(0);
  const result = await run(["state", "deploy"], true);
  expect(JSON.parse(result.stdout)).toEqual({ url: origin });
  expect(writes()).toEqual([]);

  if (!cloud.worker) throw new Error("Expected a deployed Worker");

  cloud.worker.subdomain = { enabled: false };
  writeFileSync(config, custom);
  await expect(run(["deploy"], true)).rejects.toThrow(/notation state deploy/);
  expect(writes()).toEqual([]);
  await run(["state", "deploy"], true);
  expect(writes()).toEqual(["PATCH"]);
  expect(readFileSync(config, "utf8")).toBe(pin(custom));
}, 60000);

it("refuses an incompatible coordinator and retries a dropped handshake during upgrade", async () => {
  const { cloud, config, code, custom, pin, run, token } = await deployed();
  const uploaded = cloud.versions[0].modules[0].content_base64;
  const older = Buffer.from(uploaded, "base64").toString() + "\n";
  cloud.versions[0].modules[0].content_base64 =
    Buffer.from(older).toString("base64");
  writeFileSync(config, code);
  await run(["deploy"], true);
  expect(writes()).toEqual([]);
  expect(readFileSync(config, "utf8")).toBe(pin(code));

  // An older coordinator doesn't know the path, so Durable refuses it.
  const incompatible = older.replace('"/locked"', '"/unknown"');
  expect(incompatible).not.toBe(older);
  cloud.versions[0].modules[0].content_base64 =
    Buffer.from(incompatible).toString("base64");
  writeFileSync(config, code);
  const upgrade = /state store is too old.*notation state deploy/;
  await expect(run(["deploy"], true)).rejects.toThrow(upgrade);
  expect(writes()).toEqual([]);
  writeFileSync(config, pin(code));
  await expect(run(["plan"])).rejects.toThrow(upgrade);
  await expect(run(["deploy"])).rejects.toThrow(upgrade);

  writeFileSync(config, pin(custom));
  writeFileSync(join(root, ".env"), "NOTATION_STATE_TOKEN=wrong-default");
  writeFileSync(join(root, ".private"), "STORE=wrong");
  await expect(run(["state", "deploy"], true)).rejects.toThrow(
    /Check the URL and the token/,
  );
  expect(writes()).toEqual([]);
  expect(cloud.versions).toHaveLength(1);
  writeFileSync(join(root, ".private"), `STORE=${token}`);
  // Retry a dropped connection while checking the old coordinator's token.
  await run(["state", "deploy"], true, true);
  expect(writes()).toEqual(["POST"]);
  expect(cloud.versions[1].modules[0].content_base64).toBe(uploaded);
  await run(["deploy"]);
}, 60000);
