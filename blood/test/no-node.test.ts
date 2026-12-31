import { existsSync, globSync } from "node:fs";
import { cp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, inject, test, vi } from "vitest";
import { changes } from "./helpers/checks";
import { Coordinator } from "./helpers/coordinator";
import { nativePath } from "./helpers/native";
import {
  Project,
  type PlanNode,
  type RunOptions,
  planNodes,
} from "./helpers/project";

async function setup(
  project: Project,
  ...tools: string[]
): Promise<RunOptions> {
  // The app only imports the SDK. Leave its tests and test dependencies out.
  await cp(
    join(import.meta.dirname, "../packages/notation"),
    join(project.dir, "sdk"),
    {
      recursive: true,
      filter: (file) => !file.endsWith("_tests.blood"),
    },
  );
  await cp(
    join(import.meta.dirname, "../packages/blueprints"),
    join(project.dir, "blueprints"),
    { recursive: true },
  );
  await project.write(
    "sdk/package.blood",
    `Package {
    name: "notation"
    deps: [
        Dep { name: "blueprints", caps: [] },
        Dep { name: "regex", source: .Blood, caps: [] },
    ]
}`,
  );
  await project.write(
    "workspace.blood",
    'Workspace { members: [".", "sdk", "blueprints", ".notation/*"] }',
  );
  await project.write(
    "package.blood",
    `Package {
    name: "inventory"
    entry: "inventory.main"
    src: "src"
    deps: [Dep { name: "notation", source: .Path { path: "sdk" } }]
}`,
  );
  return {
    env: {
      PATH: await nativePath(project.dir, ...tools),
      HOME: process.env.HOME,
      NODE_OPTIONS: undefined,
      FIXTURE_PROGRAM: undefined,
      NOTATION_TYPESCRIPT_CLI: undefined,
    },
  };
}

function writeApp(
  project: Project,
  resources: string,
  config = project.shared
    ? 'state: .Some(notation.SharedState { url: "https://state.fake", token: .Env("STATE_TOKEN") })'
    : "",
  handlers = "",
) {
  return project.write(
    "src/main.blood",
    `namespace inventory

pub fn main() needs { std.sys.Env, std.sys.Stdio } fails { notation.cloudflare.NoAccount } {
    let app = notation.App { name: "inventory", default_stage: "dev", ${config} }
    provide { notation.cloudflare.Provider.Program, notation.aws.Provider.Program, notation.Infra.Program(app) } {
        ${resources}
    }
}
${handlers}
`,
  );
}

function app(project: Project, delay: number) {
  return writeApp(
    project,
    `let _ = notation.cloudflare.queue(id: "mail", name: "mail", delivery_delay: ${delay})
        let _ = notation.aws.event_bus(id: "audit")
        notation.zip("archive", "message.txt")`,
  );
}

async function watch(project: Project, options: RunOptions, live: boolean) {
  const delay = async () => {
    const records = live ? project.records() : await project.fakeState();
    return records.find((record) => record.id.endsWith(":mail"))?.params
      .DeliveryDelay;
  };
  await app(project, 2);
  await using watcher = project.start(
    live ? ["watch", "--live"] : ["watch"],
    options,
  );
  const deployed = (value: number) =>
    vi.waitFor(
      async () => {
        expect(await delay()).toBe(value);
        if (live) {
          expect(project.holder()).toBeNull();
        }
      },
      { timeout: 30_000 },
    );
  try {
    await deployed(2);
    await app(project, 3);
    await deployed(3);
  } finally {
    watcher.signal("SIGINT");
    const result = await watcher.done;
    expect(result.code, result.stderr + result.stdout).toBe(live ? 130 : null);
  }
}

async function needsNode(
  project: Project,
  options: RunOptions,
  args: string[],
  feature: string,
) {
  await using child = project.start(args, options);
  const result = await child.done;
  expect(result.code, result.stderr + result.stdout).toBe(2);
  expect(result.stderr).toContain(feature);
  expect(result.stderr).toContain("Install Node.js and put node on PATH");
  expect(result.stderr).toContain("npm install @notation/cli@");
}

async function liveDeployment(project: Project, options: RunOptions) {
  const run = (...args: string[]) => project.ok(args, options);
  const plan = async (...args: string[]): Promise<PlanNode[]> =>
    planNodes((await run("plan", "--live", "--json", ...args)).stdout);
  expect(changes(await plan("--engine=blood"))).toHaveLength(3);
  await run("deploy", "--live", "--concurrency=2", "--pretty");
  expect(project.records()).toHaveLength(3);
  if (project.shared) {
    expect(project.shared.proxy.posts).toContain("lock");
    expect(existsSync(join(project.dir, ".notation/workflows.db"))).toBe(false);
  }
  expect(changes(await plan())).toEqual([]);
  const before = [...project.cloud.queues.keys()];
  const replacement = await plan(
    "--replace=cloudflare:queue:mail",
    "--override-loss-protection=cloudflare:queue:mail",
  );
  expect(changes(replacement)).toEqual(["replace cloudflare:queue:mail"]);
  const hash = replacement.find((node) =>
    node.id.endsWith(":mail"),
  )!.instanceHash;
  await run(
    "deploy",
    "--live",
    "--no-compile",
    "--no-drift-detection",
    "--json",
    "--replace",
    `cloudflare:queue:mail@${hash}`,
    "--override-loss-protection",
    "cloudflare:queue:mail",
    "--yes",
  );
  expect([...project.cloud.queues.keys()]).not.toEqual(before);
  for (const command of ["plan", "deploy"]) {
    const result = await project.run(
      [command, "--live", `--credential=mail.value@${hash}=VALUE`],
      options,
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(
      "No provider in this app accepts --credential",
    );
  }
  await watch(project, options, true);
  expect(changes(await plan())).toEqual([]);
  await run("destroy", "--live", "--yes", "--json", "--concurrency", "1");
  expect(project.records()).toEqual([]);
  expect(project.cloud.inventory()).toEqual([]);
  expect(project.cloud.unknown).toEqual([]);
}

test.each(["local", "shared"])(
  "Blood CLI without Node.js, %s state",
  async (state) => {
    await using coordinator =
      state === "shared" ? await Coordinator.start() : undefined;
    await using project = await Project.empty(coordinator);
    const options = await setup(project);
    const run = (...args: string[]) => project.ok(args, options);
    await app(project, 1);
    await project.write("message.txt", "hello");
    for (const help of ["help", "-h", "--help"]) {
      expect((await run(help)).stdout).toMatch(/^ +compile /m);
    }
    await run("compile", "--config", "./package.blood");
    expect(
      (await readFile(join(project.dir, "message.txt.zip")))
        .subarray(0, 2)
        .toString(),
    ).toBe("PK");
    const graph = await project.ok(["graph", "--stage=blue"], {
      ...options,
      input: '{"id":"cloudflare:queue:mail","outputs":{}}\n',
    });
    const [header, answer] = graph.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(header.stage).toBe("blue");
    expect(header.state?.url).toBe(
      coordinator ? "https://state.fake" : undefined,
    );
    expect(answer.params.DeliveryDelay).toBe(1);
    expect(
      JSON.parse((await run("graph", "--live", "--no-compile")).stdout).stage,
    ).toBe("dev");
    expect((await run("viz")).stdout).toMatch(
      /^https:\/\/mermaid.live\/view#pako:/,
    );

    const unmanaged = await project.run(["state", "deploy", "--live"], options);
    expect(unmanaged.code).toBe(2);
    expect(unmanaged.stderr).toContain(
      coordinator
        ? "no managed Worker name"
        : "Give the app a managed SharedState",
    );
    await needsNode(project, options, ["dashboard"], "dashboard");
    await needsNode(project, options, ["dashboard", "--live"], "dashboard");
    for (const command of ["plan", "deploy", "destroy", "watch"]) {
      await needsNode(
        project,
        options,
        [command, "--live", "--engine", "typescript"],
        "--engine typescript",
      );
    }

    await run("plan", "--pretty");
    await run("deploy", "--json");
    await watch(project, options, false);
    await run("destroy", "--yes", "--pretty");
    expect(await project.fakeState()).toEqual([]);
    expect(project.cloud.requests).toEqual([]);
    expect(project.shared?.proxy.posts ?? []).toEqual([]);

    await liveDeployment(project, options);
    expect(globSync("**/node_modules", { cwd: project.dir })).toEqual([]);
  },
  180_000,
);

test.each(["state deploy", "deploy"])(
  "first %s creates the managed store without Node.js",
  async (command) => {
    await using coordinator = await Coordinator.start();
    await using project = await Project.empty(coordinator);
    project.serveStore("inventory-state");
    const options = await setup(project);
    const url = "https://inventory-state.team.workers.dev";
    await writeApp(
      project,
      'let _ = notation.cloudflare.queue(id: "mail", name: "mail")',
      'state: .Some(notation.SharedState { name: "inventory-state", token: .Env("STATE_TOKEN") })',
    );
    const state = ["state", "deploy", "--live"];
    if (command === "state deploy") {
      const result = await project.ok(
        [...state, "--json", "--config=./package.blood", "--stage", "dev"],
        options,
      );
      expect(JSON.parse(result.stdout)).toEqual({ url });
      expect(project.records()).toEqual([]);
    } else {
      const result = await project.ok(["deploy", "--live"], options);
      expect(result.stderr).toContain(url);
      expect(project.records().map((record) => record.id)).toEqual([
        "cloudflare:queue:mail",
      ]);
      expect(project.holder()).toBeNull();
    }
    expect(project.cloud.workers.get("inventory-state")?.version).toBeDefined();
    expect(existsSync(join(project.dir, ".notation/workflows.db"))).toBe(false);
    project.cloud.resetRequests();
    const again = await project.ok([...state, "--pretty"], options);
    expect(again.stdout).toContain(url);
    expect(project.cloud.writes).toEqual([]);
    expect(globSync("**/node_modules", { cwd: project.dir })).toEqual([]);
  },
  120_000,
);

test("the CLI explains which features need Node.js", async () => {
  await using project = await Project.empty();
  const options = await setup(project);
  await writeApp(
    project,
    'let _ = notation.bundle(id: "prices", entry: "prices.ts", platform: .Node)',
  );
  await needsNode(
    project,
    options,
    ["compile"],
    "JavaScript bundle 'bundle:prices'",
  );
  await writeApp(
    project,
    `let hooks = notation.ResourceType { provider: "webhooks/resources", kind: "webhooks/Hook" }
        let _ = hooks.declare("hook", Map.new<str, str>())`,
  );
  await needsNode(
    project,
    options,
    ["graph"],
    "TypeScript provider 'webhooks/resources'",
  );
  await needsNode(
    project,
    options,
    ["plan", "--live"],
    "TypeScript provider 'webhooks/resources'",
  );
  await needsNode(
    project,
    options,
    ["watch", "--live"],
    "TypeScript provider 'webhooks/resources'",
  );
  await writeApp(
    project,
    `let hooks = notation.StatelessType { provider: "webhooks/stateless", kind: "webhooks/Hook", driver: "Hook" }
        let _ = hooks.declare("hook", Map.new<str, str>())`,
    "stateless: true",
  );
  await needsNode(
    project,
    options,
    ["deploy", "--live"],
    "TypeScript provider 'webhooks/stateless'",
  );
  await writeApp(
    project,
    `let flow = notation.cloudflare.workflow(id: "report", class_name: "Report")
        let _ = notation.cloudflare.worker("api", .File("api.mjs"), .{
            compatibility_date: .{ year: 2026, month: 10, day: 12 },
            bindings: [("REPORT", .Workflow(flow))],
        })`,
  );
  await needsNode(project, options, ["graph"], "JavaScript exports");
  await writeApp(
    project,
    "",
    `typescript_cli: ${JSON.stringify(inject("typescriptCli"))}`,
  );
  const installed = await project.run(["dashboard"], options);
  expect(installed.code).toBe(2);
  expect(installed.stderr).toContain("put node on PATH");
  expect(installed.stderr).not.toContain("npm install");
  await project.write("notation.config.ts", "");
  await needsNode(project, options, ["compile"], "notation.config.ts");
  await needsNode(
    project,
    options,
    ["state", "deploy", "--live"],
    "notation.config.ts",
  );
  expect(project.cloud.requests).toEqual([]);
}, 120_000);

test("a stateless Blood Worker builds and deploys without Node.js", async () => {
  await using project = await Project.empty();
  const options = await setup(project, "wasm-ld");
  await writeApp(
    project,
    `let _ = hello.worker(
            compatibility_date: .{ year: 2026, month: 10, day: 12 },
            identity: .Some(notation.Identity { name: "hello", owner: "inventory" }),
        )`,
    "stateless: true",
    `
@derive(notation.cloudflare.Worker)
pub fn hello() -> str {
    "hello"
}`,
  );
  const deployed = await project.ok(["deploy", "--live", "--verbose"], options);
  expect(deployed.stderr).toMatch(
    /^Building infrastructure for inventory\nBuilding hello/,
  );
  expect(globSync(".notation/*/package.blood", { cwd: project.dir })).toEqual(
    [],
  );
  const version = project.cloud.workers.get("hello")?.version;
  expect(version?.modules.map((mod) => mod.name)).toContain("handler.wasm");
  project.cloud.resetRequests();
  const reused = await project.ok(
    ["deploy", "--live", "--no-compile", "--verbose"],
    options,
  );
  expect(reused.stderr).not.toContain("Building");
  expect(project.cloud.writes).toEqual([]);
  const source = await readFile(join(project.dir, "src/main.blood"), "utf8");
  await project.write(
    "src/main.blood",
    source.replace('    "hello"', "    42"),
  );
  const failed = await project.run(["deploy", "--live"], options);
  expect(failed.code).toBe(2);
  expect(failed.stderr).toContain("main.blood");
  expect(project.cloud.writes).toEqual([]);

  await project.write(
    "src/main.blood",
    source.replace('    "hello"', '    "hi"'),
  );
  await project.ok(["deploy", "--live"], options);
  const updated = project.cloud.workers.get("hello")?.version;
  expect(updated?.modules).toBeDefined();
  expect(updated?.modules).not.toEqual(version?.modules);
  expect(existsSync(project.database)).toBe(false);
}, 120_000);

test("a live deploy shows the public Worker URL without a dashboard", async () => {
  await using project = await Project.empty();
  const options = await setup(project);
  await project.write(
    "hello.mjs",
    "export default {fetch(){return new Response('hello')}}",
  );
  await writeApp(
    project,
    `let _ = notation.cloudflare.worker("hello", .File("hello.mjs"), .{
            compatibility_date: .{ year: 2026, month: 10, day: 12 },
        })`,
  );
  const args = ["deploy", "--pretty"];
  const preview = await project.ok(args, options);
  expect(preview.stdout).not.toContain("workers.dev");
  const live = await project.ok([...args, "--live"], options);
  const [name] = project.cloud.workers.keys();
  expect(live.stdout).toContain(
    `cloudflare:worker:hello:subdomain: https://${name}.team.workers.dev`,
  );
  const json = await project.ok(["deploy", "--live", "--json"], options);
  for (const line of json.stdout.trim().split("\n")) {
    JSON.parse(line);
  }
}, 120_000);
