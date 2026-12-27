import { execFile, execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { scaffoldApp } from "../../packages/create-notation/src/scaffold";
import { changes } from "./helpers/checks";
import type { Result } from "./helpers/project";

const root = join(import.meta.dirname, "../..");
let dir: string;
let app: string;
let printed: string;

/** Installs this repository's packages, and passes other commands to npm. */
const npm = (real: string) => `#!/bin/sh
set -e
[ "$1" = install ] || exec '${real}' "$@"
modules=node_modules/@notation
mkdir -p $modules/blood node_modules/.bin
for name in cli aws cloudflare core resource std; do
  ln -s '${root}/packages/'$name $modules/$name
done
# Unpack what npm would publish, so that a file missing from it is noticed.
file=$(cd '${root}/blood' && '${real}' pack --silent --pack-destination '${dir}')
tar -xzf '${dir}'/$file -C $modules/blood --strip-components 1
chmod +x $modules/blood/build-tools.mjs
ln -s ../@notation/blood/build-tools.mjs node_modules/.bin/notation-build-tools
ln -s ../@notation/cli/dist/index.js node_modules/.bin/notation
`;

/** Runs a script of the app, as its user does. */
function script(...args: string[]): Promise<Result> {
  return new Promise((resolve) => {
    execFile(
      "npm",
      ["run", "--silent", ...args],
      { cwd: app },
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
  await mkdir(join(dir, "bin"));
  const real = execFileSync("which", ["npm"], { encoding: "utf8" }).trim();
  await writeFile(join(dir, "bin/npm"), npm(real));
  await chmod(join(dir, "bin/npm"), 0o755);
  // Nothing here needs a credential, or may think that pnpm started it.
  for (const name of Object.keys(process.env)) {
    if (/^(AWS|CLOUDFLARE|NOTATION|npm)_/.test(name)) delete process.env[name];
  }
  process.env.PATH = `${join(dir, "bin")}:${process.env.PATH}`;
  process.chdir(dir);
  const log = vi.spyOn(console, "log");
  await scaffoldApp("todos", { blood: true, workspace: false });
  printed = log.mock.calls.join("\n");
  log.mockRestore();
}, 600_000);

afterAll(async () => {
  process.chdir(root);
  await rm(dir, { recursive: true, force: true });
});

describe("a new app", () => {
  test("gets the CLI and the simulator, and names the next commands", () => {
    expect(process.exitCode).toBeUndefined();
    for (const command of ["test", "plan", "sim -- GET /todos"]) {
      expect(printed).toContain(`npm run ${command}`);
    }
  });

  test("has tests of its own, which pass", async () => {
    const { code, stdout, stderr } = await script("test");
    expect(code, stdout + stderr).toBe(0);
    expect(stdout + stderr).toMatch(/passed=[1-9]/);
  });

  test("answers a request in the simulator", async () => {
    const { code, stdout, stderr } = await script(
      ...["sim", "--", "GET", "/todos"],
    );
    expect(code, stderr).toBe(0);
    expect(stdout).toContain("return 200");
    expect(stdout).toContain("Try the simulator");
  });

  test("plans, deploys and destroys without a cloud", async () => {
    const plan = async () => {
      const { code, stdout, stderr } = await script("plan");
      expect(code, stderr).toBe(0);
      return changes(JSON.parse(stdout).nodes);
    };
    expect((await plan()).length).toBeGreaterThan(5);
    const deployed = await script("deploy");
    expect(deployed.code, deployed.stderr).toBe(0);
    expect(await plan()).toEqual([]);
    const destroyed = await script("destroy");
    expect(destroyed.code, destroyed.stderr).toBe(0);
    expect((await plan()).length).toBeGreaterThan(5);
  });

  test("a mistake in the code names the file and the line", async () => {
    const file = join(app, "app/infra/api.blood");
    const code = await readFile(file, "utf8");
    await writeFile(file, code.replace('"/todos"', "42"));
    const plan = await script("plan");
    await writeFile(file, code);
    expect(plan.code).toBe(1);
    expect(plan.stderr).toMatch(/infra\/api\.blood:\d+/);
  });
});
