import { describe, expect, test } from "vitest";
import { engines, expectSettled, using } from "./helpers/checks";
import { Project, type StateRecord } from "./helpers/project";

const start = "visibility=30 delay=5";
const edits: [string, string][] = [
  ["nothing", start],
  ["values that update in place", "visibility=60 tries=5 delay=9 greeting=hi"],
  ["a KV key, which has to be replaced", `${start} key=welcome`],
  ["a namespace title", `${start} title=other`],
  ["fewer resources", `${start} without=mail without=limit without=audit`],
  ["a queue that others refer to", `${start} without=jobs`],
  [
    "no resources",
    "without=jobs without=audit without=settings without=mail without=photos",
  ],
];

/**
 * What the records mean. The engines generate their own name endings, and
 * write a value that isn't there in different ways.
 */
function meaning(records: StateRecord[]): unknown[] {
  const text = JSON.stringify(records, (name, value) => {
    if (
      name === "at" ||
      name === "lastOperationAt" ||
      value?.$type === "undefined"
    )
      return;
    if ((name === "needsRead" || name === "pendingDelete") && value === false) {
      return;
    }
    return typeof value === "string"
      ? value.replace(/(--dev--\w+)-[0-9a-f]{8}/, "$1")
      : value;
  });
  return JSON.parse(text).sort((a: StateRecord, b: StateRecord) =>
    a.id.localeCompare(b.id),
  );
}

describe.concurrent("both engines", () => {
  test("make the same resources and records", async () => {
    const [native, typescript] = await Promise.all(
      engines.map(async (engine) => {
        await using project = await Project.create();
        // One call at a time, so that the cloud gives out the same IDs.
        const flags = [...using(engine), "--concurrency", "1"];
        await project.deploy(start, ...flags);
        const first = meaning(project.records());
        await project.deploy("visibility=60 delay=9 without=limit", ...flags);
        return {
          first,
          second: meaning(project.records()),
        };
      }),
    );
    expect(native).toEqual(typescript);
  });

  test.each(edits)("plan the same for %s", async (_, app) => {
    await using project = await Project.create();
    await project.deploy(start);
    const [native, typescript] = await Promise.all(
      engines.map(async (engine) => project.plan(app, ...using(engine))),
    );
    const byId = (nodes: any[]) =>
      [...nodes].sort((a, b) => a.id.localeCompare(b.id));
    expect(byId(native!)).toEqual(byId(typescript!));
  });

  test("plan the same for a requested replacement", async () => {
    await using project = await Project.create();
    await project.deploy(start);
    const replace = [
      "--replace",
      "cloudflare:queue:mail",
      "--override-loss-protection",
      "cloudflare:queue:mail",
    ];
    const plans = await Promise.all(
      engines.map((engine) =>
        project.plan(start, ...replace, ...using(engine)),
      ),
    );
    const [native, typescript] = plans.map((nodes) =>
      nodes.find(({ id }) => id === "cloudflare:queue:mail"),
    );
    expect(native!.instanceHash).toMatch(/^[0-9a-f]{8}$/);
    expect(native).toEqual(typescript);
  });

  test("take turns on one app", async () => {
    await using project = await Project.create();
    for (const [index, [, app]] of edits.entries()) {
      await project.deploy(app, ...using(engines[index % 2]!));
      await expectSettled(project, app);
    }
    expect(project.cloud.inventory()).toEqual([]);
  });

  test("stop at the same refusal, and finish when it's gone", async () => {
    for (const engine of engines) {
      await using project = await Project.create();
      const { cloud } = project;
      cloud.refuse = ({ name }) =>
        name === "sqs CreateQueue"
          ? {
              status: 403,
              body: '{"__type":"AccessDenied","message":"not authorized to sqs:CreateQueue"}',
            }
          : undefined;
      const failed = await project.run(
        ["deploy", "--live", "--no-compile", ...using(engine)],
        { app: start },
      );
      expect(failed.code, engine).toBe(1);
      expect(failed.stdout + failed.stderr, engine).toContain(
        "not authorized to sqs:CreateQueue",
      );
      // The rest of the app doesn't depend on the queues.
      expect(
        project
          .records()
          .map(({ id }) => id)
          .sort(),
        engine,
      ).toEqual([
        "aws:eventbridge-bus:audit",
        "cloudflare:kv-namespace:settings",
        "cloudflare:kv-value:greeting",
        "cloudflare:kv-value:limit",
        "cloudflare:queue:mail",
        "cloudflare:r2-bucket:photos",
      ]);
      cloud.refuse = undefined;
      const other = engines.find((name) => name !== engine)!;
      await project.deploy(start, ...using(other));
      await expectSettled(project, start);
    }
  });
});

test.each(engines)(
  "%s leaves an existing queue alone after a crash at the first lookup",
  async (engine) => {
    await using project = await Project.create();
    const { cloud } = project;
    // The queue name has a random suffix. Occupy it before answering the lookup.
    cloud.onQueueLookup = (url) => {
      cloud.sqs.set(url, {});
      cloud.onQueueLookup = undefined;
    };
    cloud.intercept({
      at: 1,
      effect: "kept",
      then: () => running.signal("SIGKILL"),
    });
    const running = project.start(
      ["deploy", "--live", "--no-compile", ...using(engine)],
      { app: "without=audit without=settings without=mail without=photos" },
    );
    expect((await running.done).code).toBeNull();
    expect(cloud.requests.map(({ name }) => name)).toEqual([
      "sts GetCallerIdentity",
      "sqs GetQueueUrl",
    ]);
    expect(cloud.sqs.size).toBe(1);
    const interrupted = project.records();
    project.expireLease();
    await project.destroy("", ...using(engine));
    expect(cloud.deletedQueueUrls).toEqual([]);
    expect(cloud.sqs.size).toBe(1);
    expect(interrupted).toEqual([]);
  },
);

test.each(engines)(
  "%s stops before creating a queue when the lookup is inconclusive",
  async (engine) => {
    const app = "without=audit without=settings without=mail without=photos";
    for (const reply of [
      { status: 200, body: "{}" },
      {
        status: 400,
        body: JSON.stringify({
          __type: "com.amazonaws.sqs#QueueDoesNotExist",
          message:
            "The specified queue does not exist or you do not have access to it.",
        }),
      },
    ]) {
      await using project = await Project.create();
      const { cloud } = project;
      cloud.refuse = ({ name }) =>
        name === "sqs GetQueueUrl" ? reply : undefined;
      const failed = await project.run(
        ["deploy", "--live", "--no-compile", ...using(engine)],
        { app },
      );
      expect(failed.code, reply.body).toBe(1);
      if (reply.status === 400) {
        expect(failed.stdout + failed.stderr).toContain(
          "Check the queue name, AWS region and sqs:GetQueueUrl permission.",
        );
      }
      expect(cloud.requests.map(({ name }) => name)).toEqual([
        "sts GetCallerIdentity",
        "sqs GetQueueUrl",
      ]);
      expect(project.records()).toEqual([]);
    }
  },
);
