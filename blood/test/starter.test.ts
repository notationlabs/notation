import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";
import { changes } from "./helpers/checks";
import { nativePath } from "./helpers/native";
import { planNodes, type Result } from "./helpers/project";

const root = join(import.meta.dirname, "../..");
let dir: string;
let app: string;
let created: Result;
let env: NodeJS.ProcessEnv;

function run(
  program: string,
  args: string[],
  cwd = app,
  environment = env,
): Promise<Result> {
  return new Promise((resolve) => {
    execFile(
      program,
      args,
      { cwd, env: environment },
      (error, stdout, stderr) =>
        resolve({
          code: error ? ((error.code as unknown as number) ?? null) : 0,
          stdout,
          stderr,
        }),
    );
  });
}

beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "notation-starter-")));
  app = join(dir, "todos");
  const bin = dirname(inject("notation"));
  // No command here needs a credential.
  env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(AWS|CLOUDFLARE|NOTATION)_/.test(name),
    ),
  );
  env.BLOOD_PKG_ALLOW_LOCAL = "1";
  env.PATH = `${bin}:${await nativePath(dir)}`;
  expect(await readFile(join(bin, "notation-coordinator.mjs"))).toEqual(
    await readFile(join(root, "blood/notation-coordinator.mjs")),
  );
  created = await run("notation", ["new", "todos"], dir);
}, 600_000);

afterAll(() => rm(dir, { recursive: true, force: true }));

describe("a new app", () => {
  test("is created, and names the next commands", () => {
    expect(created.code, created.stderr).toBe(0);
    for (const command of ["blood test", "sim GET /todos", "notation plan"]) {
      expect(created.stderr).toContain(command);
    }
  });

  test("new explains where to run it without overwriting a folder", async () => {
    for (const name of [".", "todos"]) {
      const result = await run("notation", ["new", name], dir);
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("new folder name");
    }
  });

  test("uses the release that its commands came from", async () => {
    const manifest = await readFile(join(app, "package.blood"), "utf8");
    expect(manifest).toContain('tag: "v0.0.1"');
  });

  test("has tests of its own, which pass", async () => {
    const { code, stdout, stderr } = await run("blood", ["test"]);
    expect(code, stdout + stderr).toBe(0);
    expect(stdout + stderr).toMatch(/passed=3\b/);
  });

  test("answers a request in the simulator", async () => {
    const { code, stdout, stderr } = await run("sim", ["GET", "/todos"]);
    expect(code, stderr).toBe(0);
    expect(stdout).toContain("return 200");
    expect(stdout).toContain("Try the simulator");
  });

  test("plans, deploys and destroys without a cloud", async () => {
    const plan = async () => {
      const { code, stdout, stderr } = await run("notation", [
        "plan",
        "--json",
      ]);
      expect(code, stderr).toBe(0);
      return changes(planNodes(stdout));
    };
    expect((await plan()).length).toBeGreaterThan(5);
    const deployed = await run("notation", ["deploy"]);
    expect(deployed.code, deployed.stderr).toBe(0);
    expect(await plan()).toEqual([]);
    const destroyed = await run("notation", ["destroy", "--yes"]);
    expect(destroyed.code, destroyed.stderr).toBe(0);
    expect((await plan()).length).toBeGreaterThan(5);
  });

  test("a mistake in the code names the file and the line", async () => {
    const file = join(app, "infra/api.blood");
    const code = await readFile(file, "utf8");
    await writeFile(file, code.replace("timeout:", "timeot:"));
    const plan = await run("notation", ["plan"]);
    await writeFile(file, code);
    expect(plan.code).toBe(2);
    expect(plan.stderr).toContain("field 'timeot' here. Check its spelling");
    expect(plan.stderr).toMatch(/infra\/api\.blood:\d+/);
  });
});

test("the Cloudflare quickstart replaces the starter and plans without Node", async () => {
  const orders = join(dir, "orders");
  const created = await run("notation", ["new", "orders"], dir);
  expect(created.code, created.stderr).toBe(0);
  const guide = await readFile(
    join(root, "blood/docs/providers/cloudflare/overview.md"),
    "utf8",
  );
  const quickstart = guide.split("## Quickstart")[1]!.split("### Call")[0]!;
  const files = [
    "infra/api.blood",
    "runtime/todos.blood",
    "shared/todos.blood",
    "todos_tests.blood",
  ];
  expect(quickstart).toContain(`rm ${files.join(" ")}`);
  for (const file of files) {
    await rm(join(orders, file));
  }
  for (const [, file, code] of quickstart.matchAll(
    /^```blood \[(.+?)\]\n([\s\S]+?)^```/gm,
  )) {
    await writeFile(join(orders, file!), code!);
  }
  const account = { ...env, CLOUDFLARE_ACCOUNT_ID: "test" };
  const plan = await run("notation", ["plan", "--json"], orders, account);
  expect(plan.code, plan.stderr).toBe(0);
  expect(changes(planNodes(plan.stdout))).toEqual([
    "create cloudflare:kv-namespace:orders-cache",
    "create cloudflare:r2-bucket:orders-receipts",
    "create cloudflare:worker:status",
    "create cloudflare:worker:status:subdomain",
    "create std:worker:status:code",
  ]);
  const sim = await run("sim", ["GET", "status?id=1042"], orders, account);
  expect(sim.code).toBe(1);
  expect(sim.stderr).toContain("sim cannot run r2-get on RECEIPTS");
  expect(sim.stderr).not.toContain("blood trap");
}, 120_000);
