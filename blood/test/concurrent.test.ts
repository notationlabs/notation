import { setTimeout } from "node:timers/promises";
import { describe, expect, test, vi } from "vitest";
import {
  changes,
  expectSettled,
  recordedInventory,
  using,
} from "./helpers/checks";
import { Project, planNodes } from "./helpers/project";

const deploy = ["deploy", "--live", "--no-compile"];
const running = /[Aa]nother deploy|is running|holds/;

describe.concurrent("two runs at once", () => {
  test.each(["deploy", "destroy"])(
    "a %s is refused while a deploy runs, and changes nothing",
    async (command) => {
      await using project = await Project.create();
      const { cloud } = project;
      const resume = cloud.pauseNextReply();
      const first = project.start(deploy);
      await cloud.received(1);

      const args =
        command === "deploy" ? deploy : ["destroy", "--live", "--yes"];
      const second = await project.run(args).finally(resume);
      expect(second.code).toBe(1);
      expect(second.stderr).toContain(
        "Another deploy of inventory:dev is running",
      );
      expect(second.stdout).toContain("inventory:dev");

      expect((await first.done).code).toBe(0);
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
    const resume = project.cloud.pauseNextReply();
    const first = project.start([...deploy, ...using("typescript")]);
    await project.cloud.received(1);
    const second = await project.run(deploy).finally(resume);
    expect(second.code).toBe(1);
    expect(second.stderr).toMatch(running);
    expect((await first.done).code).toBe(0);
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

  test("without --live, deploys that start together leave a whole state file", async () => {
    await using project = await Project.create();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => project.run(["deploy"])),
    );
    for (const { code, stderr } of results) {
      if (code !== 0) expect(stderr).toContain("Another deploy of this stage");
    }
    expect(results.map(({ code }) => code)).toContain(0);
    const { stdout } = await project.ok(["plan", "--json"]);
    expect(changes(planNodes(stdout))).toEqual([]);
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
      version: 2,
      lease: { executionId: "another", expiresAt: Date.now() + 60_000 },
    });
    const writes = cloud.writes.length;
    const stopped = await first.done;
    expect(stopped.code).toBe(1);
    expect(stopped.stdout + stopped.stderr).toMatch(running);
    // One call can already be on its way.
    expect(cloud.writes.length - writes).toBeLessThanOrEqual(1);
    expect(project.holder()!.executionId).toBe("another");
  });
});

describe.concurrent("Ctrl-C", () => {
  test.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)(
    "%s lets the running calls finish, records them and releases the lease",
    async (signal, status) => {
      await using project = await Project.create();
      const { cloud } = project;
      cloud.delay = 500;
      const first = project.start(deploy);
      await vi.waitUntil(() => cloud.writes.length >= 2, { timeout: 20_000 });
      first.signal(signal);
      const { code, stderr, stdout } = await first.done;
      expect(code, stderr).toBe(status);
      expect(stdout).toContain("Stopping when the running cloud calls finish");
      expect(project.holder()).toBeNull();

      const { length } = cloud.requests;
      expect(recordedInventory(project.records())).toEqual(cloud.inventory());
      expect(project.records().length).toBeLessThan(8);
      await setTimeout(700);
      expect(cloud.requests).toHaveLength(length);

      cloud.delay = 0;
      await project.ok(deploy);
      await expectSettled(project);
    },
  );

  test("stops a destroy, and the next one finishes it", async () => {
    await using project = await Project.create();
    const { cloud } = project;
    await project.deploy();
    cloud.resetRequests();
    cloud.delay = 500;
    const first = project.start([
      "destroy",
      "--live",
      "--yes",
      "--concurrency",
      "2",
    ]);
    await cloud.received(1);
    first.signal("SIGINT");
    expect((await first.done).code).toBe(130);
    expect(project.holder()).toBeNull();
    expect(recordedInventory(project.records())).toEqual(cloud.inventory());
    expect(cloud.inventory()).not.toEqual([]);
    cloud.delay = 0;
    await project.destroy();
    expect(cloud.inventory()).toEqual([]);
  });

  test("a second one exits at once, and the lease has to run out", async () => {
    await using project = await Project.create();
    const { cloud } = project;
    cloud.delay = 10_000;
    const first = project.start(deploy);
    await cloud.received(1);
    first.signal("SIGINT");
    await setTimeout(1500);
    const pressed = Date.now();
    first.signal("SIGINT");
    await first.exited;
    expect(Date.now() - pressed).toBeLessThan(2000);
    expect(project.holder()).not.toBeNull();
  });
});
