import { expect, test } from "vitest";
import { changes, engines, expectSettled, using } from "./helpers/checks";
import { cloudflareError } from "./helpers/cloud";
import { Project } from "./helpers/project";

test.each(engines)(
  "reports a wait when a new queue is not yet visible with %s",
  async (engine) => {
    await using project = await Project.create();
    let delayed = false;
    project.cloud.refuse = ({ name }) => {
      if (
        !delayed &&
        name.startsWith("GET /queues/") &&
        project.cloud.queues.size
      ) {
        delayed = true;
        return cloudflareError(404, 11000, "Queue not found");
      }
    };
    const { stdout } = await project.deploy(
      "queues without=consumer without=tags",
      "--json",
      ...using(engine),
    );
    expect(
      stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toContainEqual(
      expect.objectContaining({
        event: "reconciler.operation.waiting",
        operation: "read",
        attempt: 1,
        resourceId: "cloudflare:queue:jobs",
        message: "Waiting for the provider to find the new resource",
      }),
    );
    expect(project.cloud.writes).toEqual(["POST /queues"]);
  },
);

test.each(engines)(
  "switch engines after creating a queue consumer with %s",
  async (first) => {
    await using project = await Project.create();
    const { cloud } = project;
    const second = first === "blood" ? "typescript" : "blood";
    cloud.externalQueueWorkers.add("inventory-worker");
    cloud.externalQueueWorkers.add("other");
    await project.deploy("queues", ...using(first));
    await expectSettled(project, "queues");
    const [initial] = cloud.consumers.values();
    const { queue_id: queue, consumer_id: consumer } = initial!;
    expect(initial!.script).toBe("inventory-worker");
    expect(cloud.queueTags.get(queue)).toEqual({ team: "shop" });

    const changed = "queues limits dead team=platform name=renamed";
    await project.deploy(changed, ...using(second));
    await expectSettled(project, changed);
    expect(cloud.queues.get(queue)!.queue_name).toBe("renamed");
    expect(cloud.queueTags.get(queue)).toEqual({ team: "platform" });
    expect(cloud.consumers.get(queue)).toMatchObject({
      consumer_id: consumer,
      dead_letter_queue: "inventory-failed",
      settings: {
        batch_size: 5,
        max_retries: 0,
        retry_delay: 9,
        max_concurrency: 2,
        max_wait_time_ms: 0,
      },
    });
    cloud.consumers.get(queue)!.settings.max_retries = 7;
    cloud.queueTags.set(queue, { extra: "drift" });
    expect(changes(await project.plan(changed, ...using(first)))).toEqual(
      changes(await project.plan(changed, ...using(second))),
    );
    await project.deploy(changed, ...using(first));
    await expectSettled(project, changed);
    expect(cloud.consumers.get(queue)!.settings.max_retries).toBe(0);
    expect(cloud.queueTags.get(queue)).toEqual({ team: "platform" });

    await project.deploy("queues", ...using(second));
    await expectSettled(project, "queues");
    expect(cloud.queues.size).toBe(1);
    expect(cloud.consumers.get(queue)!.dead_letter_queue).toBeUndefined();
    expect(cloud.consumers.get(queue)!.settings).toEqual({
      batch_size: 10,
      max_retries: 3,
      retry_delay: 0,
      max_wait_time_ms: 5000,
    });
    await project.deploy("queues script=other", ...using(first));
    const next = cloud.consumers.get(queue)!;
    expect(next.script).toBe("other");
    expect(next.consumer_id).not.toBe(consumer);

    await project.deploy("queues pull", ...using(second));
    await expectSettled(project, "queues pull");
    const pull = cloud.consumers.get(queue)!;
    expect(pull.consumer_id).not.toBe(next.consumer_id);
    expect(pull.type).toBe("http_pull");
    expect(pull.settings.visibility_timeout_ms).toBe(12000);
    await project.deploy("queues pull timeout=0", ...using(first));
    expect(cloud.consumers.get(queue)!.settings.visibility_timeout_ms).toBe(0);
    expect(cloud.consumers.get(queue)!.consumer_id).toBe(pull.consumer_id);
    cloud.resetRequests();
    await project.destroy("queues pull timeout=0", ...using(second));
    expect(cloud.writes.at(-1)).toBe(`DELETE /queues/${queue}`);
    expect(cloud.writes).toContain(
      `DELETE /queues/${queue}/consumers/${pull.consumer_id}`,
    );
    expect(cloud.inventory()).toEqual([]);
  },
);

test("queue replacement moves its tags and consumer to the new ID", async () => {
  await using project = await Project.create();
  const { cloud } = project;
  cloud.externalQueueWorkers.add("inventory-worker");
  await project.deploy("queues", ...using("typescript"));
  const [old] = cloud.queues.keys();
  const override = ["--override-loss-protection", "cloudflare:queue:jobs"];
  const plan = await project.plan(
    "queues",
    ...using("typescript"),
    "--replace",
    "cloudflare:queue:jobs",
    ...override,
  );
  const replacement = plan.find((node) => node.id === "cloudflare:queue:jobs")!;
  expect(replacement.deletes).toBe("messages");
  const hash = replacement.instanceHash;
  await project.deploy(
    "queues",
    "--replace",
    `cloudflare:queue:jobs@${hash}`,
    ...override,
  );
  expect(cloud.queues.has(old!)).toBe(false);
  expect(cloud.queueTags.has(old!)).toBe(false);
  expect(cloud.consumers.has(old!)).toBe(false);
  await expectSettled(project, "queues");
});

test("deploy refuses existing consumers and tags, including concurrent tags", async () => {
  await using project = await Project.create();
  const { cloud } = project;
  await project.deploy("queues without=consumer without=tags");
  const [queue] = cloud.queues.keys();
  cloud.consumers.set(queue!, {
    queue_id: queue!,
    consumer_id: "external",
    type: "http_pull",
    settings: {},
  });
  cloud.resetRequests();
  await expect(project.deploy("queues without=tags")).rejects.toThrow(
    /already has a consumer[\s\S]*by a deploy that failed partway, delete it and deploy again/,
  );
  expect(cloud.writes).toEqual([]);
  cloud.queueTags.set(queue!, { team: "external" });
  await expect(project.deploy("queues without=consumer")).rejects.toThrow(
    /already has tags/,
  );
  expect(cloud.writes).toEqual([]);
  cloud.queueTags.clear();
  cloud.delay = 10;
  await expect(
    project.deploy("queues without=consumer duplicate", "--concurrency", "4"),
  ).rejects.toThrow(/already has tags/);
  expect(cloud.writes).toEqual(["PUT /tags"]);
  expect(cloud.consumers.get(queue!)!.consumer_id).toBe("external");
});

test("a missing consumer is recreated without changing its queue", async () => {
  await using project = await Project.create();
  const { cloud } = project;
  await project.deploy("queues pull", ...using("typescript"));
  const [before] = cloud.consumers.values();
  cloud.consumers.clear();
  await project.deploy("queues pull");
  expect(cloud.consumers.get(before!.queue_id)!.consumer_id).not.toBe(
    before!.consumer_id,
  );
  await expectSettled(project, "queues pull");
});

test("a queue in use stays in state for a retry", async () => {
  await using project = await Project.create();
  const app = "queues without=consumer without=tags name=orders";
  await project.deploy(app);
  const [queue] = project.cloud.queues.keys();
  project.cloud.refuse = ({ name }) => {
    if (name === `DELETE /queues/${queue}`) {
      return cloudflareError(400, 11005, "Queue has a Worker producer");
    }
  };
  const result = await project.run(["destroy", "--live", "--yes"], {
    app,
  });
  expect(result.code).toBe(1);
  expect(result.stdout).toContain("queue 'orders'. Check its Worker producers");
  expect(result.stdout).toContain("Queue has a Worker producer");
  expect(project.records().map((r) => r.id)).toContain("cloudflare:queue:jobs");
  project.cloud.refuse = undefined;
  await project.destroy(app);
  expect(project.cloud.queues.size).toBe(0);
});

test.each(engines)(
  "%s retries a rate-limited queue read without repeating a peer's read",
  async (engine) => {
    await using project = await Project.create();
    const app = "without=jobs without=audit without=settings";
    await project.deploy(app);
    const { cloud } = project;
    cloud.resetRequests();
    let attempts = 0;
    cloud.refuse = ({ name }) => {
      if (name.startsWith("GET /queues/") && ++attempts === 1) {
        return cloudflareError(429, 971, "rate limited");
      }
    };
    expect(changes(await project.plan(app, ...using(engine)))).toEqual([]);
    expect(attempts).toBe(2);
    expect(
      cloud.requests.filter((r) => r.name.startsWith("GET /r2/")),
    ).toHaveLength(1);
    expect(cloud.writes).toEqual([]);
  },
);
