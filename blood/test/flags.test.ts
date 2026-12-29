import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { cloudflareError } from "./helpers/cloud";
import { changes, engines, using } from "./helpers/checks";
import { Project, type RunOptions } from "./helpers/project";

const live = [
  ["plan", "--live"],
  ["deploy", "--live", "--no-compile"],
];

describe.concurrent("flags", () => {
  test("a mistake prints the reason and the usage, and does nothing", async () => {
    await using project = await Project.create();
    const mistakes: [string, RegExp][] = [
      ["", /^notation new/],
      ["deplyo", /command 'deplyo'. Choose a command/],
      ["deploy extra", /command 'deploy extra'/],
      ["destroy --yes", /option '--yes'. Check the spelling/],
      ["deploy -x", /option '-x'/],
      ["deploy --stage", /--stage needs a name/],
      ["plan --stage --json", /--stage needs a name/],
      ["destroy --stage dev --stage prod", /--stage is both dev and prod/],
      ["deploy --concurrency 0", /--concurrency needs a whole number/],
      ["deploy --concurrency -1", /--concurrency needs a whole number/],
      ["deploy --concurrency=two", /--concurrency needs a whole number/],
      ["plan --concurrency 2", /--concurrency needs deploy or destroy/],
      ["plan --json --pretty", /choose one of --pretty and --json/],
      ["viz --json", /--json and --pretty need/],
      ["deploy --engine rust --live", /choose one engine/],
      ["deploy --engine typescript", /needs .* with --live/],
      ["deploy --no-compile", /--no-compile needs/],
      ["destroy --replace mail", /only plan and deploy accept replacement/],
      ["plan --replace", /--replace needs a resource ID/],
      ["plan --no-drift-detection", /only deploy has --no-drift-detection/],
      ["state deploy", /state deploy needs --live/],
      ["plan --config", /--config needs a path/],
      ["deploy --credential token.value@01234567=X", /--credential needs/],
      ["deploy --live --confirm-target", /needs one AWS account and region/],
      ["deploy --confirm-target 123456789012/eu-west-2", /with --live/],
      ["watch --live --confirm-target=1/eu", /needs plan, deploy or destroy/],
    ];
    await Promise.all(
      mistakes.map(async ([line, message]) => {
        const args = line.split(" ").filter(Boolean);
        const { code, stdout, stderr } = await project.run(args);
        expect(code, line).toBe(2);
        expect(stdout, line).toBe("");
        expect(stderr, line).toMatch(message);
        expect(stderr, line).toContain("notation deploy    create, update");
      }),
    );
    expect(project.cloud.requests).toEqual([]);
    expect(existsSync(join(project.dir, ".notation/fake"))).toBe(false);
  });

  test.each(["--help", "-h", "help", "deploy --help"])(
    "%s prints the usage to stdout",
    async (line) => {
      await using project = await Project.create();
      const { stdout, stderr } = await project.ok(line.split(" "));
      expect(stdout).toContain("notation deploy    create, update");
      expect(stderr).toBe("");
    },
  );

  test("a relative path to package.blood selects Blood even beside a TypeScript config", async () => {
    await using project = await Project.create();
    await project.write("notation.config.ts", "");
    for (const config of ["package.blood", "./package.blood"]) {
      const graph = await project.ok([
        "graph",
        "--no-compile",
        `--config=${config}`,
      ]);
      expect(JSON.parse(graph.stdout).app).toBe("inventory");
    }
  });

  test("--stage=name is the same as --stage name", async () => {
    await using project = await Project.create();
    await project.deploy("", "--stage=blue");
    expect(changes(await project.plan("", "--stage", "blue"))).toEqual([]);
    expect(changes(await project.plan())).toHaveLength(8);
  });
});

/** Neither engine makes a change in the cloud, and both say why. */
async function expectMessage(
  project: Project,
  message: RegExp,
  options: RunOptions,
): Promise<void> {
  for (const engine of engines) {
    for (const command of live) {
      const name = `${engine} ${command[0]}`;
      const args = [...command, ...using(engine)];
      const { code, stderr } = await project.run(args, options);
      expect(code, name).toBe(1);
      expect(stderr, name).toMatch(message);
      expect(stderr, name).not.toMatch(/panic|trap|\bat file:/);
    }
  }
  expect(project.cloud.writes).toEqual([]);
}

const withoutAws = "without=jobs without=audit";

describe.concurrent("an app that can't be deployed", () => {
  test.each([
    ["two resources with one ID", "twice", /audit/],
    ["a queue name with a space", "app=my_app!", /my_app!/],
    ["no name", "app=", /name/],
  ])("%s", async (_, app, message) => {
    await using project = await Project.create();
    await expectMessage(project, message, { app });
  });

  test("a stage name that isn't safe in a file name", async () => {
    await using project = await Project.create();
    for (const stage of ["a/b", "../up", "a b", "ünï"]) {
      const { code, stderr } = await project.run(["deploy", "--stage", stage]);
      expect(code, stage).toBe(1);
      expect(stderr, stage).toContain("not name-safe");
    }
    expect(project.cloud.requests).toEqual([]);
  });

  test("an unknown replacement names the ID and stage", async () => {
    await using project = await Project.create();
    const result = await project.run(["plan", "--replace", "queue:jbos"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      "inventory:dev has no resource 'queue:jbos'. Check the stage",
    );
    expect(project.cloud.requests).toEqual([]);
  });

  test("no Cloudflare account", async () => {
    await using project = await Project.create();
    for (const id of [undefined, ""]) {
      await expectMessage(project, /Set CLOUDFLARE_ACCOUNT_ID to the ID/, {
        env: { CLOUDFLARE_ACCOUNT_ID: id },
      });
    }
  });

  test("an unreachable Cloudflare endpoint names the host and next step", async () => {
    await using project = await Project.create();
    const offline = await project.run(live[1]!, {
      app: withoutAws,
      env: { FAKE_CLOUD: "http://127.0.0.1:1" },
    });
    expect(offline.code).toBe(1);
    expect(offline.stderr).toContain(
      "could not connect to api.cloudflare.com. Check your network",
    );
    expect(offline.stderr).not.toContain("CLOUDFLARE_API_TOKEN");
  });

  test("no credentials", async () => {
    await using project = await Project.create();
    const token = await project.run(live[1]!, {
      env: { CLOUDFLARE_API_TOKEN: undefined },
    });
    expect(token.code).toBe(1);
    expect(token.stderr).toContain(
      "CLOUDFLARE_API_TOKEN is missing or empty. Export an API token",
    );
    expect(token.stderr).not.toContain("fake-account");
  });

  test.each([401, 403])(
    "Cloudflare refused access with HTTP %i",
    async (status) => {
      await using project = await Project.create();
      project.cloud.refuse = () =>
        cloudflareError(status, 10000, "Authentication error");
      const result = await project.run(live[1]!, { app: withoutAws });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("Cloudflare refused GET /accounts/");
      expect(result.stderr).toContain(`HTTP ${status}`);
      expect(result.stderr).toContain("Check that CLOUDFLARE_API_TOKEN");
    },
  );

  test("a config that doesn't exist", async () => {
    await using project = await Project.create();
    const config = "nowhere/package.blood";
    const { code, stderr } = await project.run(["plan", "--config", config]);
    expect(code).toBe(1);
    expect(stderr).toContain("nowhere");
  });

  test("a compile error reaches the user", async () => {
    await using project = await Project.create();
    const bin = join(project.dir, "bin");
    await mkdir(bin);
    const error = "[check] rejected type_mismatch: expected `str`, found `u64`";
    await writeFile(
      join(bin, "blood"),
      `#!/bin/sh\necho '${error}' >&2\nexit 1\n`,
      { mode: 0o755 },
    );
    const PATH = `${bin}:${process.env.PATH}`;
    const { code, stderr } = await project.run(["plan", "--pretty"], {
      env: { PATH },
    });
    expect(code).toBe(1);
    expect(stderr).toContain("Building infrastructure for");
    expect(stderr).toContain(error);
  });
});
