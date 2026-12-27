import { describe, expect, test } from "vitest";
import { expectSettled, using } from "./helpers/checks";
import { Project } from "./helpers/project";

const deploy = ["deploy", "--live", "--no-compile"];
const running = /[Aa]nother deploy|is running|holds/;

describe.concurrent("two runs at once", () => {
  test.each(["deploy", "destroy"])(
    "a %s is refused while a deploy runs, and changes nothing",
    async (command) => {
      await using project = await Project.create();
      const { cloud } = project;
      cloud.delay = 300;
      const first = project.start(deploy);
      await cloud.received(1);

      const args = command === "deploy" ? deploy : ["destroy", "--live"];
      const second = await project.run(args);
      expect(second.code).toBe(1);
      expect(second.stderr).toContain(
        "Another deploy of inventory:dev is running",
      );
      expect(second.stdout).toBe("");

      expect((await first.done).code).toBe(0);
      cloud.delay = 0;
      await expectSettled(project);
    },
  );

  test("only one of several deploys that start together makes the resources", async () => {
    await using project = await Project.create();
    project.cloud.delay = 20;
    const results = await Promise.all(
      Array.from({ length: 5 }, () => project.run(deploy)),
    );
    // A late one can start after the first has finished, and find no work.
    expect(results.some(({ code }) => code === 0)).toBe(true);
    for (const { code, stderr } of results) {
      if (code !== 0) expect(stderr).toMatch(running);
    }
    project.cloud.delay = 0;
    await expectSettled(project);
  });

  test("a plan can run during a deploy", async () => {
    await using project = await Project.create();
    project.cloud.delay = 100;
    const first = project.start(deploy);
    await project.cloud.received(5);
    await project.plan();
    expect((await first.done).code).toBe(0);
  });

  test("the native engine is refused while the TypeScript engine deploys", async () => {
    await using project = await Project.create();
    project.cloud.delay = 300;
    const first = project.start([...deploy, ...using("typescript")]);
    await project.cloud.received(1);
    const second = await project.run(deploy);
    expect(second.code).toBe(1);
    expect(second.stderr).toMatch(running);
    expect((await first.done).code).toBe(0);
    project.cloud.delay = 0;
    await expectSettled(project);
  });

  test("the TypeScript engine doesn't deploy while the native engine does", async () => {
    await using project = await Project.create();
    project.cloud.delay = 200;
    const first = project.start(deploy);
    await project.cloud.received(1);
    const second = await project.run([...deploy, ...using("typescript")]);
    expect((await first.done).code).toBe(0);
    if (second.code !== 0) expect(second.stderr).toMatch(running);
    project.cloud.delay = 0;
    await expectSettled(project);
  });

  test("different stages deploy at the same time", async () => {
    await using project = await Project.create();
    const prod = "title=prod mail=prod photos=prod-photos";
    project.cloud.delay = 20;
    const results = await Promise.all([
      project.run(deploy),
      project.run([...deploy, "--stage", "prod"], { app: prod }),
    ]);
    expect(results.map(({ code, stderr }) => [code, stderr])).toEqual([
      [0, expect.any(String)],
      [0, expect.any(String)],
    ]);
    project.cloud.delay = 0;
    await project.destroy(prod, "--stage", "prod");
    await expectSettled(project);
  });

  test("a deploy without --live refuses a second one, and says how to clear a stale lock", async () => {
    await using project = await Project.create();
    await project.ok(["deploy"]);
    const lock = ".notation/fake/inventory--dev.json.lock";
    await project.write(lock, "");
    const refused = await project.run(["deploy"]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(`delete ${lock}`);
    await project.remove(lock);
    await project.ok(["deploy"]);
  });
});

describe.concurrent("the lease of a killed deploy", () => {
  test("blocks the next deploy for at most a minute", async () => {
    await using project = await Project.create();
    project.cloud.intercept({
      at: 0,
      effect: "lost",
      then: () => first.signal("SIGKILL"),
    });
    const first = project.start(deploy);
    await first.done;

    const left = project.holder()!.expiresAt - Date.now();
    expect(left).toBeGreaterThan(30_000);
    expect(left).toBeLessThanOrEqual(60_000);
    const blocked = await project.run(deploy);
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain(
      "Another deploy of inventory:dev is running",
    );
    expect(project.holder()!.expiresAt - Date.now()).toBeLessThanOrEqual(left);

    project.expireLease();
    expect((await project.run(deploy)).code).toBe(0);
  });

  test("a deploy that lost its lease makes no more changes", async () => {
    await using project = await Project.create();
    const { cloud } = project;
    cloud.delay = 300;
    const first = project.start([...deploy, "--concurrency", "1"]);
    await cloud.received(2);
    // As if the laptop slept for a minute, and another machine deployed.
    project.setState("notation/deployment-hold", "inventory:dev", {
      holder: { executionId: "another", expiresAt: Date.now() + 60_000 },
    });
    const writes = cloud.writes.length;
    const stopped = await first.done;
    expect(stopped.code).toBe(1);
    expect(stopped.stderr).toMatch(running);
    // One call can already be on its way.
    expect(cloud.writes.length - writes).toBeLessThanOrEqual(1);
    expect(project.holder()!.executionId).toBe("another");
  });

  test.each(["SIGINT", "SIGTERM"] as const)(
    "%s releases it, so that the next deploy can start at once",
    async (signal) => {
      await using project = await Project.create();
      const { cloud } = project;
      // The call that the signal interrupts only looks for a resource.
      cloud.delay = 1000;
      const first = project.start([...deploy, "--concurrency", "1"]);
      await cloud.received(1);
      first.signal(signal);
      const stopped = await first.done;
      cloud.delay = 0;
      expect(stopped.code).toBe(signal === "SIGINT" ? 130 : 143);
      expect(project.holder()).toBeNull();
      expect((await project.run(deploy)).code).toBe(0);
      await expectSettled(project);
    },
  );
});
