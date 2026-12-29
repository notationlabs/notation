import { describe, expect, test } from "vitest";
import { engines, using } from "./helpers/checks";
import { beyondLogin } from "./helpers/cloud";
import { Project } from "./helpers/project";

function events(stdout: string) {
  return stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

describe.concurrent.each(engines)("output of the %s engine", (engine) => {
  test("plan checks the accounts and a failed plan ends with its error", async () => {
    await using project = await Project.create();
    const args = ["plan", "--live", ...using(engine)];
    const { stdout } = await project.ok(args);
    expect(stdout).toContain("Planning inventory:dev");
    expect(stdout).toContain("AWS 123456789012, eu-west-2");
    expect(stdout).toContain("Cloudflare fake-account");
    expect(project.cloud.logins.sort()).toEqual([
      "Cloudflare verify",
      "sts GetCallerIdentity",
    ]);
    expect(project.cloud.requests.filter(beyondLogin)).toEqual([]);
    const failed = await project.run([...args, "--json"], {
      env: { CLOUDFLARE_API_TOKEN: undefined },
    });
    expect(failed.code).toBe(2);
    expect(events(failed.stdout).at(-1)).toMatchObject({
      version: 1,
      event: "plan.finished",
      status: "failed",
      error: { message: expect.stringContaining("CLOUDFLARE_API_TOKEN") },
    });
  });

  test("a script can approve just the list it reviewed", async () => {
    await using project = await Project.create();
    await project.deploy();
    const before = project.records();
    project.cloud.resetRequests();
    const deploy = [
      "deploy",
      "--live",
      "--no-compile",
      "--json",
      ...using(engine),
    ];
    const app = "without=mail";
    const first = await project.run(deploy, { app });
    expect(first.code, first.stderr).toBe(3);
    const review = events(first.stdout).at(-1);
    expect(review).toMatchObject({
      version: 1,
      event: "approval.required",
      workflow: "deploy",
      deploymentId: "inventory:dev",
      code: expect.stringMatching(/^[0-9a-f]{8}$/),
      deletes: [
        {
          id: "cloudflare:queue:mail",
          decision: "delete-orphan",
          data: "messages",
        },
      ],
    });
    expect(review.command).toContain("--approve " + review.code);
    const approved = [...deploy, "--approve", review.code];
    const changed = await project.run(approved, { app: app + " without=jobs" });
    expect(changed.code).toBe(3);
    expect(changed.stderr).toContain("not the ones");
    expect(project.records()).toEqual(before);
    expect(project.cloud.writes).toEqual([]);
    const done = await project.ok(approved, { app });
    expect(events(done.stdout).at(-1)).toMatchObject({
      event: "reconciler.run.finished",
      status: "ok",
      deleted: 1,
    });
    expect(project.cloud.queues.size).toBe(0);
    const refused = await project.run(["destroy", "--live", ...using(engine)], {
      app,
    });
    expect(refused.code).toBe(3);
    expect(refused.stdout).toContain("With data loss:");
    expect(refused.stderr).toContain("--approve");
    await project.destroy(app, ...using(engine));
    expect(project.records()).toEqual([]);
  });
});

describe.concurrent("native commands", () => {
  test("approval covers the queue found after an interrupted create", async () => {
    await using project = await Project.create();
    const app = "without=audit without=mail without=settings without=photos";
    await project.deploy(app);
    const id = "aws:sqs-queue:jobs";
    const jobs = project.records().find((row) => row.id === id)!;
    project.setState("notation/resource-state-v2", `inventory%3Adev:${id}`, {
      ...jobs,
      lastOperation: "creating",
      output: {},
    });
    const deploy = ["deploy", "--live", "--no-compile", "--json"];
    const options = { app: app + " fifo" };
    const review = await project.run(deploy, options);
    expect(review.code, review.stderr).toBe(3);
    const approval = events(review.stdout).at(-1);
    expect(approval.deletes).toContainEqual(
      expect.objectContaining({ id, decision: "replace", data: "messages" }),
    );
    await project.ok([...deploy, "--approve", approval.code], options);
    expect(project.cloud.sqs.has(String(jobs.output.QueueUrl))).toBe(false);
    expect(
      project.records().find((row) => row.id === id)?.params.FifoQueue,
    ).toBe(true);
  });

  test("status reads the saved deployment and skips provider logins", async () => {
    await using project = await Project.create();
    await project.deploy();
    project.cloud.resetRequests();
    const env = {
      AWS_ACCESS_KEY_ID: undefined,
      CLOUDFLARE_API_TOKEN: undefined,
    };
    const { stdout } = await project.ok(["status", "--live"], { env });
    expect(stdout).toContain("inventory:dev\nFrom the saved state");
    expect(stdout).toContain("· aws:sqs-queue:jobs");
    expect(stdout).toContain("8 resources");
    const json = await project.ok(["status", "--live", "--json"], { env });
    const rows = events(json.stdout);
    expect(rows).toHaveLength(9);
    expect(rows.at(-1)).toMatchObject({
      event: "status.finished",
      resources: 8,
      status: "ok",
    });
    expect(rows[0]).toMatchObject({
      event: "status.resource",
      status: "deployed",
    });
    expect(json.stdout).not.toContain("params");
    expect((await project.ok(["status"])).stdout).toContain(
      "Nothing is deployed",
    );
    expect(project.cloud.requests).toEqual([]);
    expect(project.cloud.logins).toEqual([]);
  });

  test("graph, plan and the text view use the same IDs", async () => {
    await using project = await Project.create();
    const graph = JSON.parse((await project.ok(["graph"])).stdout);
    const plan = await project.plan();
    expect(graph.resources.map(({ id }: { id: string }) => id).sort()).toEqual(
      plan.map(({ id }) => id).sort(),
    );
    const pretty = await project.ok(["plan", "--pretty", "--json"]);
    expect(pretty.stdout).toMatch(/^\{\n  "/);
    const text = await project.ok(["deploy", "--pretty"]);
    expect(text.stdout).toContain("+ cloudflare:queue:mail");
    const verbose = await project.ok(["deploy", "--verbose"]);
    expect(verbose.stdout).toContain("· cloudflare:queue:mail  unchanged");
  });
});
