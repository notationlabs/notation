import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, inject, test, vi } from "vitest";
import { expectSettled, recordedInventory } from "./helpers/checks";
import { Project } from "./helpers/project";
import { during } from "./helpers/sleep";

/** Starts watch on an app whose code is the file `app.txt`. */
async function watching(project: Project) {
  const program = join(project.dir, ".notation/app");
  await project.write("app.txt", "visibility=30");
  await project.write(
    ".notation/app",
    `#!/bin/sh\nINVENTORY="$(cat '${project.dir}/app.txt')" exec '${inject("fixture")}'\n`,
  );
  await chmod(program, 0o755);
  return project.start(["watch", "--live"], {
    env: { FIXTURE_PROGRAM: program },
  });
}

const visibility = (project: Project) =>
  project.records().find((record) => record.id.endsWith("jobs"))?.params
    .VisibilityTimeout;

const deployed = (project: Project, seconds: number) =>
  vi.waitFor(
    () => {
      expect(Number(visibility(project))).toBe(seconds);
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
    expect(stdout).toContain("Save a change to deploy again or press Ctrl-C");
    expect(stderr.match(/Building infrastructure for inventory/g)).toHaveLength(
      2,
    );
    expect(project.holder()).toBeNull();
    await expectSettled(project, "visibility=60");
  });

  test("carries on after a deploy that failed", async () => {
    await using project = await Project.create();
    await using watch = await watching(project);
    await deployed(project, 30);
    await project.write("app.txt", "twice");
    await watch.waitForOutput("Fix the error and save a change to retry");
    await project.write("app.txt", "visibility=60");
    await deployed(project, 60);
    watch.signal("SIGINT");
    const { stdout } = await watch.done;
    expect(stdout).toContain("Fix the error and save a change to retry");
    expect(stdout).toContain(
      "declares resource 'eventbridge-bus:audit' more than once",
    );
  });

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
