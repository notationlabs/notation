import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { engines, using, type Engine } from "./helpers/checks";
import { cloudflareError } from "./helpers/cloud";
import { Project } from "./helpers/project";

const app = "stateless stateless-worker";
const code = "export default { fetch() { return new Response('hello') } }";
const native = { NOTATION_TYPESCRIPT_CLI: "/no-node" };

async function run(
  project: Project,
  engine: Engine,
  edits = "",
  token?: string,
) {
  const output = await project.ok(
    ["deploy", "--live", "--no-compile", ...using(engine)],
    {
      app: `${app} ${edits}`,
      env: { ...(engine === "blood" && native), CANDIDATE: token },
    },
  );
  if (token) {
    expect(JSON.stringify(output)).not.toContain(token);
  }
  expect(existsSync(project.database)).toBe(false);
  expect(project.cloud.unknown).toEqual([]);
  const version = project.cloud.workers.get("orders")!.version!;
  return project.cloud.workerSecrets.get(version.id)!;
}

test.each(engines)(
  "stateless Worker, route, KV and secret across engines starting with %s",
  async (first) => {
    await using project = await Project.create();
    await project.write("api.mjs", code);
    const { cloud } = project;
    const next = first === "blood" ? "typescript" : "blood";
    const edits = "kv secret";
    const initial = await run(project, first, edits, "original-secret");
    expect(initial.get("KEY")).toBe("original-secret");
    cloud.resetRequests();
    await run(project, next, edits);
    expect(cloud.writes).toEqual([]);
    await project.write("api.mjs", code + "\n");
    const inherited = await run(project, next, edits);
    expect(inherited.get("KEY")).toBe("original-secret");
    expect(cloud.writes).toHaveLength(1);
    cloud.resetRequests();
    const rotated = await run(
      project,
      first,
      edits + " revision=r2",
      "rotated-secret",
    );
    expect(rotated.get("KEY")).toBe("rotated-secret");
    expect(cloud.writes).toHaveLength(1);
    cloud.resetRequests();
    await run(project, next, edits + " revision=r2 data=other logs previews");
    expect(cloud.writes).toHaveLength(3);
    expect(cloud.writes.join(" ")).not.toContain("versions");
    cloud.resetRequests();
    const result = await project.run(["deploy", "--live", "--no-compile"], {
      app: app + " owner=other",
      env: native,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Worker 'orders'");
    expect(result.stderr).toContain("notation:owner:other");
    expect(result.stderr).toContain("choose an unused Worker name");
    expect(cloud.writes).toEqual([]);
  },
);

test("initialise a deferred writer after creation and inherit it without the file", async () => {
  await using project = await Project.create();
  await project.write("api.mjs", code);
  execFileSync("git", ["init", "-q"], { cwd: project.dir });
  await project.write(".gitignore", ".env\n");
  const saved = (await run(project, "blood", "generate")).get("TOKEN");
  expect(saved).toHaveLength(43);
  await project.write(".env", "");
  await project.write("api.mjs", code + "\n");
  expect((await run(project, "typescript", "generate")).get("TOKEN")).toBe(
    saved,
  );
  expect((await run(project, "blood", "generate")).get("TOKEN")).toBe(saved);
});

test("deploy a compiled Worker with no Node or TypeScript CLI", async () => {
  await using project = await Project.create();
  const bin = join(project.dir, "bin");
  await mkdir(bin);
  await symlink("/bin/pwd", join(bin, "pwd"));
  await symlink("/usr/bin/env", join(bin, "env"));
  await symlink(
    join(import.meta.dirname, "helpers/bin/curl"),
    join(bin, "curl"),
  );
  await project.write("api.mjs", code);
  const options = { app, env: { ...native, PATH: bin } };
  const deploy = () =>
    project.ok(["deploy", "--live", "--no-compile"], options);
  await deploy();
  const { cloud } = project;
  const version = cloud.requests.findIndex(
    (r) => r.name.startsWith("POST ") && r.name.endsWith("/versions"),
  );
  expect(version).toBeGreaterThan(0);
  expect(cloud.workers.get("orders")?.subdomain?.enabled).toBe(true);
  cloud.resetRequests();
  await deploy();
  expect(cloud.writes).toEqual([]);
  const first = cloud.requests.length;
  cloud.resetRequests();
  await project.write("api.mjs", code + "\n");
  await deploy();
  const upload = cloud.requests.findIndex(
    (r) => r.name.startsWith("POST ") && r.name.endsWith("/versions"),
  );
  expect(upload).toBeGreaterThan(0);
  cloud.resetRequests();
  cloud.intercept({ at: upload, effect: "kept", then() {} });
  await project.write("api.mjs", code);
  await deploy();
  expect(cloud.writes).toHaveLength(1);
  cloud.resetRequests();
  await deploy();
  expect(cloud.requests).toHaveLength(first);
  expect(cloud.writes).toEqual([]);
});

test("stateless watch publishes edited files without opening state", async () => {
  await using project = await Project.create();
  await project.write("api.mjs", code);
  await using watch = project.start(["watch", "--live"], { app, env: native });
  const worker = () => project.cloud.workers.get("orders");
  await vi.waitUntil(() => worker()?.subdomain?.enabled, { timeout: 20_000 });
  const first = worker()?.version?.id;
  await project.write("api.mjs", code + "\n");
  await vi.waitUntil(() => worker()?.version?.id !== first, {
    timeout: 20_000,
  });
  watch.signal("SIGINT");
  expect((await watch.done).code).toBe(130);
  expect(existsSync(project.database)).toBe(false);
});

test.each(["create", "update", "readback"])(
  "redact secrets from a stateless Worker %s failure",
  async (phase) => {
    await using project = await Project.create();
    await project.write("api.mjs", code);
    if (phase === "update") {
      await run(project, "blood", "secret", "first-sample");
    }
    const token = 'sensitive-sample"\\\nvalue';
    const escaped = JSON.stringify(token).slice(1, -1);
    const encoded = Buffer.from(token).toString("base64");
    let published = false;
    project.cloud.refuse = ({ name, writes }) => {
      if (writes && name.endsWith("/versions")) {
        published = true;
        if (phase === "readback") {
          return undefined;
        }
      } else if (!published || writes) {
        return undefined;
      }
      return cloudflareError(
        400,
        10068,
        `rejected raw=${token} escaped=${escaped} base64=${encoded}`,
      );
    };
    const result = await project.run(["deploy", "--live", "--no-compile"], {
      app: app + " secret revision=r2",
      env: { ...native, CANDIDATE: token },
    });
    expect(result.code).toBe(1);
    const output = result.stdout + result.stderr;
    expect(output).toContain("Worker 'orders'");
    expect(output).toContain(
      "rejected raw=[redacted] escaped=[redacted] base64=[redacted]",
    );
    expect(output).not.toContain("sensitive-sample");
    expect(output).not.toContain(encoded);
    expect(existsSync(project.database)).toBe(false);
  },
);

test("identify the missing script file and the secret source before creating a Worker", async () => {
  await using project = await Project.create();
  const deploy = () =>
    project.run(["deploy", "--live", "--no-compile"], {
      app: app + " secret",
      env: { ...native, CANDIDATE: undefined },
    });
  const file = await deploy();
  expect(file.code).toBe(1);
  expect(file.stderr).toContain("api.mjs");
  expect(file.stderr).toContain("read permissions");
  await project.write("api.mjs", code);
  const source = await deploy();
  expect(source.code).toBe(1);
  expect(source.stderr).toContain("Worker 'orders'");
  expect(source.stderr).toContain("Secret 'KEY'");
  expect(source.stderr).toContain("environment variable 'CANDIDATE'");
  expect(source.stderr).toContain("Export it");
  expect(project.cloud.writes).toEqual([]);
});

test("identify a KV lookup error before creating a namespace", async () => {
  await using project = await Project.create();
  await project.write("api.mjs", code);
  project.cloud.refuse = ({ name }) =>
    name.endsWith("/storage/kv/namespaces")
      ? cloudflareError(403, 10000, "permission denied")
      : undefined;
  const result = await project.run(["deploy", "--live", "--no-compile"], {
    app: app + " kv",
    env: native,
  });
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("KV namespace 'cache'");
  expect(result.stderr).toContain("API token permissions");
  expect(result.stderr).toContain("permission denied");
  expect(project.cloud.writes).toEqual([]);
});
