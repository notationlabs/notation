import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  changes,
  engines,
  expectSettled,
  using,
  type Engine,
} from "./helpers/checks";
import { Project, planNodes } from "./helpers/project";

type Event = {
  event: string;
  resourceId: string;
  decision?: string;
  operation?: string;
  status?: string;
  reason?: string;
};

const events = (stdout: string): Event[] =>
  stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

/** What a deploy says it did, in the words of a plan. */
function done(stdout: string): string[] {
  return events(stdout)
    .flatMap(({ event, resourceId, decision, operation, status, reason }) => {
      if (event === "reconciler.deploy.decision" && decision !== "noop") {
        return [`${decision} ${resourceId}`];
      }
      const orphan = operation === "delete" && status === "success" && !reason;
      return orphan ? [`delete-orphan ${resourceId}`] : [];
    })
    .sort();
}

const everything = [
  "create aws:eventbridge-bus:audit",
  "create aws:sqs-queue:failed",
  "create aws:sqs-queue:jobs",
  "create cloudflare:kv-namespace:settings",
  "create cloudflare:kv-value:greeting",
  "create cloudflare:kv-value:limit",
  "create cloudflare:queue:mail",
  "create cloudflare:r2-bucket:photos",
];

/** Each edit follows the one before it. */
const edits: { name: string; app: string; plan: string[] }[] = [
  { name: "create", app: "", plan: everything },
  {
    name: "change in place",
    app: "visibility=60 delay=5 title=renamed greeting=hi",
    plan: [
      "update aws:sqs-queue:jobs",
      "update cloudflare:kv-namespace:settings",
      "update cloudflare:kv-value:greeting",
      "update cloudflare:queue:mail",
    ],
  },
  {
    name: "unset an option",
    app: "title=renamed greeting=hi",
    plan: ["update aws:sqs-queue:jobs", "update cloudflare:queue:mail"],
  },
  {
    name: "remove some",
    app: "title=renamed greeting=hi without=mail without=limit without=audit",
    plan: [
      "delete-orphan aws:eventbridge-bus:audit",
      "delete-orphan cloudflare:kv-value:limit",
      "delete-orphan cloudflare:queue:mail",
    ],
  },
  {
    name: "add one back and remove another",
    app: "title=renamed greeting=hi without=limit without=audit without=jobs",
    plan: [
      "create cloudflare:queue:mail",
      "delete-orphan aws:sqs-queue:failed",
      "delete-orphan aws:sqs-queue:jobs",
    ],
  },
];

describe.concurrent.each(engines)("with the %s engine", (engine: Engine) => {
  test(
    "each deploy of an app's life does what plan said",
    { timeout: 120_000 },
    async () => {
      await using project = await Project.create();
      const { cloud } = project;
      for (const { name, app, plan } of edits) {
        cloud.resetRequests();
        const planned = await project.plan(app, ...using(engine));
        expect(changes(planned), name).toEqual(plan);
        expect(cloud.writes, `writes by the plan to ${name}`).toEqual([]);

        const { stdout } = await project.deploy(
          app,
          "--json",
          ...using(engine),
        );
        expect(done(stdout), name).toEqual(plan);
        await expectSettled(project, app);
      }

      await project.destroy(edits.at(-1)!.app, ...using(engine));
      expect(cloud.inventory()).toEqual([]);
      expect(project.records()).toEqual([]);
      expect(project.holder()).toBeNull();

      cloud.resetRequests();
      await project.destroy(edits.at(-1)!.app, ...using(engine));
      expect(cloud.writes).toEqual([]);
      await project.deploy("", ...using(engine));
      await expectSettled(project);
    },
  );

  test("a change that can't be made in place replaces the resource", async () => {
    await using project = await Project.create();
    const { cloud } = project;
    await project.deploy("", ...using(engine));
    const before = [...cloud.sqs.keys()];

    const app = "fifo key=welcome";
    const planned = await project.plan(app, ...using(engine));
    expect(changes(planned)).toEqual([
      "replace aws:sqs-queue:failed",
      "replace aws:sqs-queue:jobs",
      "replace cloudflare:kv-value:greeting",
    ]);
    await project.deploy(app, ...using(engine));
    await expectSettled(project, app);
    expect([...cloud.sqs.keys()].every((url) => url.endsWith(".fifo"))).toBe(
      true,
    );
    expect([...cloud.sqs.keys()]).not.toEqual(expect.arrayContaining(before));
    expect([...cloud.namespaces.values()][0]!.keys).toEqual(
      new Map([
        ["limit", "10"],
        ["welcome", "hello"],
      ]),
    );
  });

  test("taking back a retired KV key never deletes the new value", async () => {
    await using project = await Project.create();
    const { cloud } = project;
    const app = "without=jobs without=mail without=audit without=photos";
    const flags = using(engine);
    await project.deploy(app, ...flags);
    const keys = [...cloud.namespaces.values()][0]!.keys;
    const entry = () =>
      project.records().find(({ id }) => id.endsWith(":greeting"));
    const deploy = (...args: string[]) =>
      project.run(["deploy", "--live", "--no-compile", ...flags], {
        app: [app, ...args].join(" "),
      });

    cloud.refuse = ({ name }) =>
      name.startsWith("DELETE ") && name.endsWith("/values/greeting")
        ? {
            status: 403,
            body: '{"success":false,"errors":[{"code":10000,"message":"in use"}]}',
          }
        : undefined;
    expect((await deploy("key=welcome")).code).toBe(1);
    cloud.refuse = undefined;
    const before = entry();
    expect(before?.params.Key).toBe("welcome");
    expect(before?.retired).toHaveLength(1);
    expect(keys.has("greeting")).toBe(true);

    expect((await deploy()).code).toBe(1);
    expect(entry()).toEqual(before);
    keys.delete("greeting");
    const restored = app + " greeting=back";
    expect(changes(await project.plan(restored, ...flags))).toEqual([
      "replace cloudflare:kv-value:greeting",
    ]);
    await project.deploy(restored, ...flags);
    expect(keys.get("greeting")).toBe("back");
    expect(keys.has("welcome")).toBe(false);
    await expectSettled(project, restored);
  });

  test("a deploy repairs what someone changed or deleted in the cloud", async () => {
    await using project = await Project.create();
    const { cloud } = project;
    await project.deploy("", ...using(engine));
    const jobs = [...cloud.sqs.keys()].find((url) => url.includes("jobs"))!;
    cloud.sqs.get(jobs)!.VisibilityTimeout = "99";
    cloud.buses.clear();

    cloud.resetRequests();
    await project.deploy("", "--no-drift-detection", ...using(engine));
    expect(cloud.writes).toEqual([]);

    const planned = await project.plan("", ...using(engine));
    expect(changes(planned)).toEqual([
      "drift-recreate aws:eventbridge-bus:audit",
      "drift-update aws:sqs-queue:jobs",
    ]);
    await project.deploy("", ...using(engine));
    expect(cloud.sqs.get(jobs)!.VisibilityTimeout).toBe("30");
    await expectSettled(project);
  });

  test("a requested replacement needs the hash and the override", async () => {
    await using project = await Project.create();
    const { cloud } = project;
    await project.deploy("", ...using(engine));
    const before = [...cloud.queues.keys()];

    const replace = (target: string, ...flags: string[]) =>
      project.run([
        ...["deploy", "--live", "--no-compile", ...using(engine)],
        ...["--replace", target, ...flags],
      ]);
    const override = ["--override-loss-protection", "cloudflare:queue:mail"];
    cloud.resetRequests();
    for (const [target, flags] of [
      ["cloudflare:queue:mail", override],
      ["cloudflare:queue:mail@00000000", override],
      ["nothing@00000000", []],
    ] as const) {
      const refused = await replace(target, ...flags);
      expect(refused.code, target).toBe(2);
      expect(refused.stderr).toContain(target.split("@")[0]);
    }

    const planned = await project.plan(
      "",
      ...using(engine),
      ...["--replace", "cloudflare:queue:mail", ...override],
    );
    expect(changes(planned)).toEqual(["replace cloudflare:queue:mail"]);
    const hash = planned.find(
      (node) => node.id === "cloudflare:queue:mail",
    )!.instanceHash;
    const unprotected = await replace(`cloudflare:queue:mail@${hash}`);
    expect(unprotected.code).toBe(2);
    expect(unprotected.stderr).toContain("--override-loss-protection");
    expect(cloud.writes).toEqual([]);

    const replaced = await replace(
      `cloudflare:queue:mail@${hash}`,
      ...override,
      "--yes",
    );
    expect(replaced.stderr).not.toContain("failed");
    expect(replaced.code).toBe(0);
    expect([...cloud.queues.keys()]).not.toEqual(before);
    cloud.resetRequests();
    const stale = await replace(`mail@${hash}`, ...override);
    expect(stale.code).toBe(2);
    expect(cloud.writes).toEqual([]);
    await expectSettled(project);
  });
});

describe.concurrent("without --live", () => {
  test("an app's life calls no cloud", async () => {
    await using project = await Project.create();
    const { cloud } = project;
    // The local preview has to work before anyone has an account.
    const env = {
      AWS_REGION: undefined,
      AWS_ACCESS_KEY_ID: undefined,
      AWS_SECRET_ACCESS_KEY: undefined,
      CLOUDFLARE_API_TOKEN: undefined,
    };
    const plan = async (app: string) =>
      changes(
        planNodes((await project.ok(["plan", "--json"], { app, env })).stdout),
      );
    for (const { name, app, plan: expected } of edits) {
      expect(await plan(app), name).toEqual(expected);
      const { stdout } = await project.ok(["deploy", "--json", "--yes"], {
        app,
        env,
      });
      expect(done(stdout), name).toEqual(expected);
      expect(await plan(app), `after ${name}`).toEqual([]);
    }
    const { stdout } = await project.ok(["destroy", "--pretty", "--yes"], {
      env,
    });
    expect(stdout).toContain("This made no cloud calls");
    expect(await project.fakeState()).toEqual([]);
    expect(cloud.requests).toEqual([]);
    expect(await readdir(join(project.dir, ".notation"))).not.toContain(
      "workflows.db",
    );
  });

  test("the preview and the live deployment keep separate state", async () => {
    await using project = await Project.create();
    await project.ok(["deploy"]);
    expect(changes(await project.plan())).toEqual(everything);
    await project.deploy();
    await project.ok(["destroy", "--yes"]);
    await expectSettled(project);
  });
});

describe.concurrent("stages and directories", () => {
  test("a stage doesn't see or delete another stage's resources", async () => {
    await using project = await Project.create();
    const prod = "title=prod mail=prod photos=prod-photos";
    await project.deploy();
    await project.deploy(prod, "--stage", "prod");
    const both = project.cloud.inventory();
    expect(changes(await project.plan())).toEqual([]);

    await project.destroy(prod, "--stage=prod");
    expect(project.cloud.inventory()).toHaveLength(both.length / 2);
    await expectSettled(project);
  });

  test("a command works from a subdirectory and through --config", async () => {
    await using project = await Project.create();
    await project.deploy();
    const nested = join(project.dir, "infra/nested");
    await mkdir(nested, { recursive: true });
    await writeFile(join(nested, "queue.blood"), "");

    const args = ["plan", "--live", "--json"];
    const below = await project.ok(args, { cwd: nested });
    expect(changes(planNodes(below.stdout))).toEqual([]);

    const config = join(project.dir, "package.blood");
    const outside = await project.ok([...args, "--config", config], {
      cwd: "/",
    });
    expect(changes(planNodes(outside.stdout))).toEqual([]);
    // A usage error in the project's process keeps its exit code.
    expect((await project.run(["plan", "--nope"], { cwd: nested })).code).toBe(
      2,
    );
  });
});

test("nested map callbacks receive the outputs of qualified resources", async () => {
  await using project = await Project.create();
  const app = "mapped without=jobs without=audit without=mail without=photos";
  await project.deploy(app);
  const namespace = project.cloud.namespaces.get("ns-1")!;
  expect(namespace.keys.get("label")).toBe('"using namespace ns-1"');
  expect(changes(await project.plan(app))).toEqual([]);
});
