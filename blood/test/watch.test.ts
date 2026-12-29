import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, inject, test, vi } from "vitest";
import {
  engines,
  expectSettled,
  recordedInventory,
  using,
  type Engine,
} from "./helpers/checks";
import { Project } from "./helpers/project";
import { during } from "./helpers/sleep";

/** Starts watch on an app whose code is the file `app.txt`. */
const running = new WeakMap<Project, ReturnType<Project["start"]>>();

async function watching(project: Project, engine: Engine = "blood") {
  const program = join(project.dir, ".notation/app");
  await project.write("app.txt", "visibility=30");
  await project.write(
    ".notation/app",
    `#!/bin/sh\nINVENTORY="$(cat '${project.dir}/app.txt')" exec '${inject("fixture")}'\n`,
  );
  await chmod(program, 0o755);
  const watch = project.start(["watch", "--live", ...using(engine)], {
    env: { FIXTURE_PROGRAM: program },
  });
  running.set(project, watch);
  return watch;
}

const visibility = (project: Project) =>
  project.records().find((record) => record.id.endsWith("jobs"))?.params
    .VisibilityTimeout;

const deployed = (project: Project, seconds: number) =>
  vi.waitFor(
    () => {
      expect(
        Number(visibility(project)),
        `${running.get(project)?.stdout}${running.get(project)?.stderr}`,
      ).toBe(seconds);
      expect(project.holder()).toBeNull();
    },
    { timeout: 20_000, interval: 100 },
  );

describe.concurrent("watch", () => {
  test("deploys each edit, and Ctrl-C ends it between deploys", async () => {
    await using project = await Project.create();
    await using watch = await watching(project);
    await deployed(project, 30);
    await project.write("app.txt", "visibility=45");
    await project.write("app.txt", "visibility=60");
    await deployed(project, 60);
    watch.signal("SIGINT");
    const { code, stdout, stderr } = await watch.done;
    expect(code).toBe(130);
    expect(stdout).toContain("Watching inventory:dev, Ctrl-C to stop");
    // One deploy for both edits.
    expect(stdout.match(/app\.txt/g), stderr).toHaveLength(1);
    expect(project.holder()).toBeNull();
    await expectSettled(project, "visibility=60");
  });

  test("carries on after a deploy that failed", async () => {
    await using project = await Project.create();
    await using watch = await watching(project);
    await deployed(project, 30);
    await project.write("app.txt", "twice");
    await watch.waitForOutput("more than once", "stderr");
    await project.write("app.txt", "visibility=60");
    await deployed(project, 60);
    watch.signal("SIGINT");
    expect((await watch.done).stderr).toContain(
      "declares resource 'eventbridge-bus:audit' more than once",
    );
  });

  test.each(engines)(
    "shows a destructive edit and waits for a new save with %s",
    async (engine) => {
      await using project = await Project.create();
      await using watch = await watching(project, engine);
      await deployed(project, 30);
      project.cloud.resetRequests();
      await project.write("app.txt", "without=mail visibility=60");
      await vi.waitUntil(() => watch.stdout.includes("another terminal"), {
        timeout: 20_000,
      });
      expect(watch.stdout).toMatch(/\d\d:\d\d:\d\d  app.txt/);
      expect(watch.stdout).toContain(
        "Not deployed, because it would delete data",
      );
      expect(watch.stdout).toContain("cloudflare:queue:mail  and its messages");
      expect(watch.stdout).toContain("notation deploy --stage dev --live");
      expect(project.cloud.writes).toEqual([]);
      await project.write("app.txt", "visibility=60");
      await deployed(project, 60);
      watch.signal("SIGINT");
      expect((await watch.done).code).toBe(130);
      expect(
        watch.stdout.match(/Watching inventory:dev, Ctrl-C to stop/g),
      ).toHaveLength(1);
    },
  );

  test("Ctrl-C in a deploy records the running calls and ends the watch", async () => {
    await using project = await Project.create();
    const { cloud } = project;
    const pause = cloud.stall((request) => request.writes, 2);
    await using watch = await watching(project);
    await during(watch, pause.reached);
    watch.signal("SIGINT");
    await watch.waitForOutput("Stopping when the running cloud calls finish");
    pause.resume();
    expect((await watch.done).code).toBe(130);
    expect(project.holder()).toBeNull();
    expect(recordedInventory(project.records())).toEqual(cloud.inventory());
  });
});
