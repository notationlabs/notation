import { existsSync } from "node:fs";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { type Engine, engines, expectSettled, using } from "./helpers/checks";
import { Coordinator } from "./helpers/coordinator";
import { Project } from "./helpers/project";
import { args } from "./helpers/sleep";
import { deliver, StateProxy } from "./helpers/state-proxy";

const app =
  "without=jobs without=audit without=mail without=photos without=limit";
const local = { env: { INVENTORY: app } };
const commands = ["plan", "deploy", "destroy"] as const;

const database = (project: Project) =>
  join(project.dir, ".notation/workflows.db");

/** Moves the local database away, after the resources in it were deleted. */
async function retireLocal(project: Project): Promise<string> {
  project.cloud.namespaces.clear();
  const old = join(project.dir, "old.db");
  await rename(database(project), old);
  return old;
}

function run(project: Project, command: string, engine: Engine) {
  const extra = command === "plan" ? [] : ["--yes"];
  if (command === "deploy") extra.push("--no-compile");
  return project.run([command, "--live", ...extra, ...using(engine)], { app });
}

describe.each(engines)("switching to shared state, with %s", (engine) => {
  const other = engine === "blood" ? "typescript" : "blood";

  test("stops while only the local database has the stage", async () => {
    await using coordinator = await Coordinator.start();
    await using project = await Project.create(coordinator);
    await project.ok(args("deploy", other), local);
    const before = project.cloud.inventory();
    expect(before).not.toEqual([]);
    project.cloud.resetRequests();

    for (const command of commands) {
      const { code, stdout, stderr } = await run(project, command, engine);
      expect(code, command).toBe(2);
      expect(stdout, command).not.toContain("plan.resource");
      expect(stderr).toContain(
        "The shared store has no records of inventory:dev",
      );
      expect(stderr).toContain(".notation/workflows.db has 2 resources");
      expect(stderr).toContain("run notation destroy");
      expect(stderr).toContain("--stage dev");
      expect(stderr).toContain("--live");
    }
    expect(project.cloud.requests).toEqual([]);
    expect(project.records()).toEqual([]);
    expect(project.holder()).toBeNull();

    // What the message says for someone who doesn't need the resources.
    await project.ok(args("destroy", engine), local);
    expect(project.cloud.inventory()).toEqual([]);
    const deployed = await project.deploy(app, ...using(engine));
    expect(deployed.stderr).not.toContain("local database");
    await expectSettled(project, app);
  });

  test("goes on once the local database is out of the way", async () => {
    await using coordinator = await Coordinator.start();
    await using project = await Project.create(coordinator);
    await project.ok(args("deploy", other), local);
    await retireLocal(project);
    await project.deploy(app, ...using(engine));
    expect(existsSync(database(project))).toBe(false);
    await expectSettled(project, app);
  });

  test("warns when both have the stage", async () => {
    await using coordinator = await Coordinator.start();
    await using project = await Project.create(coordinator);
    await project.ok(args("deploy", other), local);
    const old = await retireLocal(project);
    await project.deploy(app, ...using(other));
    await rename(old, database(project));
    for (const command of commands) {
      const { code, stderr } = await run(project, command, engine);
      expect(code, command).toBe(0);
      expect(stderr).toContain(
        "Warning: inventory:dev has records in the shared store, and 2 resources in the local database",
      );
    }
    expect(project.cloud.inventory()).toEqual([]);
  });

  test("warns about a local copy before asking for approval", async () => {
    await using coordinator = await Coordinator.start();
    await using project = await Project.create(coordinator);
    await project.ok(args("deploy", other), local);
    const old = await retireLocal(project);
    await project.deploy(app, ...using(other));
    await rename(old, database(project));

    for (const command of ["deploy", "destroy"]) {
      const result = await project.run([command, "--live", ...using(engine)], {
        app: app + " without=settings",
      });
      expect(result.code, result.stderr).toBe(3);
      expect(result.stderr).toContain("local database");
      expect(result.stderr).toContain("--approve");
    }
  });

  test("checks again if the other engine destroys before the lock", async () => {
    await using coordinator = await Coordinator.start();
    await using project = await Project.create(coordinator);
    await project.ok(args("deploy", other), local);
    const old = await retireLocal(project);
    await project.deploy(app, ...using(other));
    await rename(old, database(project));

    const { proxy, object } = project.shared!;
    const otherProxy = await StateProxy.start(object.url);
    const waiting = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    proxy.route = async (write) => {
      if (write.takesLock) {
        waiting.resolve();
        await resume.promise;
      }
      await deliver(write, proxy);
    };
    const deploy = run(project, "deploy", engine);
    try {
      await waiting.promise;
      await project.ok(args("destroy", other), { app, proxy: otherProxy });
      expect(project.records()).toEqual([]);
      project.cloud.resetRequests();
    } finally {
      resume.resolve();
      await otherProxy.stop();
    }
    const result = await deploy;
    expect(result.stderr).toContain("The shared store has no records");
    expect(result.code).toBe(2);
    expect(project.cloud.writes).toEqual([]);
    expect(project.holder()).toBeNull();
  });

  test("ignores the local records of another stage", async () => {
    await using coordinator = await Coordinator.start();
    await using project = await Project.create(coordinator);
    await project.ok([...args("deploy", other), "--stage", "test"], local);
    const { code, stderr } = await run(project, "plan", engine);
    expect(code).toBe(0);
    expect(stderr).not.toContain("local database");
  });
});
