import { setTimeout } from "node:timers/promises";
import { describe, expect, test } from "vitest";
import {
  changes,
  expectSettled,
  recordedInventory,
  using,
} from "./helpers/checks";
import { beyondLogin } from "./helpers/cloud";
import { Project, planNodes } from "./helpers/project";
import { during } from "./helpers/sleep";

const deploy = ["deploy", "--live", "--no-compile"];
const running = /[Aa]nother deploy|is running|holds/;

describe.concurrent("two runs at once", () => {
  test.each(["deploy", "destroy"])(
    "a %s is refused while a deploy runs, and changes nothing",
    async (command) => {
      await using project = await Project.create();
      const pause = project.cloud.stall(beyondLogin);
      await using first = project.start(deploy);
      await during(first, pause.reached);

      const args =
        command === "deploy" ? deploy : ["destroy", "--live", "--yes"];
      const second = await project.run(args);
      expect(second.code).toBe(2);
      expect(second.stderr).toContain(
        "Another deploy of inventory:dev is running",
      );
      expect(second.stdout).toContain("inventory:dev");

      pause.resume();
      const result = await first.done;
      expect(result.code, result.stderr).toBe(0);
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
    const pause = project.cloud.stall(4);
    await using first = project.start(deploy);
    await during(first, pause.reached);
    await project.plan();
    pause.resume();
    const result = await first.done;
    expect(result.code, result.stderr).toBe(0);
  });

  test("the native engine is refused while the TypeScript engine deploys", async () => {
    await using project = await Project.create();
    // Both engines check the logins before they take the lock.
    const pause = project.cloud.stall(beyondLogin);
    await using first = project.start([...deploy, ...using("typescript")]);
    await during(first, pause.reached);
    const second = await project.run(deploy);
    expect(second.code).toBe(2);
    expect(second.stderr).toMatch(running);
    pause.resume();
    const result = await first.done;
    expect(result.code, result.stderr).toBe(0);
    await expectSettled(project);
  });

  test("the TypeScript engine waits for the native engine to finish", async () => {
    await using project = await Project.create();
    const pause = project.cloud.stall(beyondLogin);
    await using first = project.start(deploy);
    await during(first, pause.reached);
    const holder = project.holder()!.executionId;
    await using second = project.start([
      ...deploy,
      ...using("typescript"),
      "--json",
    ]);
    await second.waitForOutput("reconciler.hold.waiting");
    expect(project.holder()!.executionId).toBe(holder);
    pause.resume();
    for (const result of await Promise.all([first.done, second.done])) {
      expect(result.code, result.stderr + result.stdout).toBe(0);
    }
    await expectSettled(project);
  });

  test("different stages deploy at the same time", async () => {
    await using project = await Project.create();
    const prod = "title=prod mail=prod photos=prod-photos";
    let stalled = false;
    const pause = project.cloud.stall((request) => {
      if (stalled || !beyondLogin(request)) return false;
      return (stalled = true);
    });
    await using first = project.start(deploy);
    await during(first, pause.reached);
    const second = await project.run([...deploy, "--stage", "prod"], {
      app: prod,
    });
    pause.resume();
    const results = [await first.done, second];
    expect(results.map(({ code, stderr }) => [code, stderr])).toEqual([
      [0, expect.any(String)],
      [0, expect.any(String)],
    ]);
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
      at: 1, // After the login check, and with the lock.
      effect: "lost",
      then: () => first.signal("SIGKILL"),
    });
    const started = Date.now();
    await using first = project.start(deploy);
    await first.done;

    const { expiresAt } = project.holder()!;
    expect(expiresAt).toBeGreaterThanOrEqual(started + 60_000);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 60_000);
    const blocked = await project.run(deploy);
    expect(blocked.code).toBe(2);
    expect(blocked.stderr).toContain(
      "Another deploy of inventory:dev is running",
    );
    expect(project.holder()!.expiresAt).toBe(expiresAt);

    project.expireLease();
    expect((await project.run(deploy)).code).toBe(0);
  });

  test("a deploy that lost its lease makes no more changes", async () => {
    await using project = await Project.create();
    const { cloud } = project;
    const pause = project.cloud.stall(1);
    await using first = project.start([...deploy, "--concurrency", "1"]);
    await during(first, pause.reached);
    // As if the laptop slept for a minute, and another machine deployed.
    project.setState("notation/deployment-hold", "inventory:dev", {
      version: 2,
      lease: { executionId: "another", expiresAt: Date.now() + 60_000 },
    });
    const writes = cloud.writes.length;
    pause.resume();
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
      const pause = cloud.stall((request) => request.writes, 2);
      await using first = project.start(deploy);
      await during(first, pause.reached);
      first.signal(signal);
      await first.waitForOutput("Stopping when the running cloud calls finish");
      pause.resume();
      const { code, stderr, stdout } = await first.done;
      expect(code, stderr).toBe(status);
      expect(stdout).toContain("Stopping when the running cloud calls finish");
      expect(project.holder()).toBeNull();

      const { length } = cloud.requests;
      expect(recordedInventory(project.records())).toEqual(cloud.inventory());
      expect(project.records().length).toBeLessThan(8);
      await setTimeout(700);
      expect(cloud.requests).toHaveLength(length);

      await project.ok(deploy);
      await expectSettled(project);
    },
  );

  test("stops a destroy, and the next one finishes it", async () => {
    await using project = await Project.create();
    const { cloud } = project;
    await project.deploy();
    cloud.resetRequests();
    const pause = project.cloud.stall(beyondLogin);
    await using first = project.start([
      "destroy",
      "--live",
      "--yes",
      "--concurrency",
      "2",
    ]);
    await during(first, pause.reached);
    first.signal("SIGINT");
    await first.waitForOutput("Stopping when the running cloud calls finish");
    pause.resume();
    expect((await first.done).code).toBe(130);
    expect(project.holder()).toBeNull();
    expect(recordedInventory(project.records())).toEqual(cloud.inventory());
    expect(cloud.inventory()).not.toEqual([]);
    await project.destroy();
    expect(cloud.inventory()).toEqual([]);
  });

  test("a second one exits at once, and the lease has to run out", async () => {
    await using project = await Project.create();
    const pause = project.cloud.stall(beyondLogin);
    await using first = project.start(deploy);
    await during(first, pause.reached);
    first.signal("SIGINT");
    await first.waitForOutput("Stopping when the running cloud calls finish");
    // The CLI treats signals within a second as the same Ctrl-C forwarded by a parent.
    await setTimeout(1001);
    const pressed = performance.now();
    first.signal("SIGINT");
    await first.exited;
    // The second signal must end the CLI while the cloud still owes a reply.
    pause.resume();
    expect(performance.now() - pressed).toBeLessThan(2000);
    expect((await first.done).code).toBe(130);
    expect(project.holder()).not.toBeNull();
  });
});
