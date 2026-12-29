import { rmSync } from "node:fs";
import path from "node:path";
import { beforeAll, expect, it } from "vitest";
import { api, describeE2e, queuesWithPrefix, useProject } from "../e2e";

type StoredConsumer = {
  consumer_id: string;
  type: "worker" | "http_pull";
  script?: string;
  dead_letter_queue?: string;
  settings: Record<string, number>;
};

type Config = Record<string, unknown>;

describeE2e("QueueConsumer", () => {
  const project = useProject();
  const names = {
    jobs: `${project.scope}jobs`,
    failed: `${project.scope}failed`,
  };

  // `$` starts an expression. Every other value is written as JSON.
  const code = (config: Config) =>
    `{ ${Object.entries(config)
      .map(([param, value]) =>
        typeof value === "string" && value.startsWith("$")
          ? `${param}: ${value.slice(1)}`
          : `${param}: ${JSON.stringify(value)}`,
      )
      .join(", ")} }`;

  const worker = (id: "first" | "second") => ({
    Type: "worker",
    ScriptName: `$${id}.scriptName`,
  });
  const deadLetters = { DeadLetterQueue: `$failed.outputRef("QueueName")` };
  const settings = {
    ...deadLetters,
    BatchSize: 1,
    MaxRetries: 0,
    RetryDelay: 86_400,
    MaxConcurrency: 250,
    MaxWaitTimeMs: 0,
  };
  const pull = { Type: "http_pull", VisibilityTimeoutMs: 43_200_000 };

  /** Declares a consumer of each queue that has a config. */
  function writeProject(
    consumers: { jobs?: Config; failed?: Config },
    workers: ("first" | "second")[] = ["first", "second"],
  ) {
    project.write(
      "infra/main.ts",
      `
      import { queues } from "@notation/cloudflare/resources";
      ${workers.map((id) => `import { ${id} } from "../runtime/${id}";`).join("\n")}

      const jobs = new queues.Queue("queue:jobs", { config: { QueueName: "${names.jobs}" } });
      const failed = new queues.Queue("queue:failed", { config: { QueueName: "${names.failed}" } });
      ${Object.entries(consumers)
        .map(
          ([queue, config]) =>
            `new queues.QueueConsumer("consumer:${queue}", { config: { QueueId: ${queue}.outputRef("QueueId"), ...${code(config)} } });`,
        )
        .join("\n")}
      `,
    );
  }

  async function decisions(): Promise<Record<string, string>> {
    const plan = await project.plan();
    return Object.fromEntries(
      plan.nodes
        .filter(({ id }: { id: string }) =>
          id.startsWith("cloudflare:queue-consumer:consumer:"),
        )
        .map(({ id, decision }: { id: string; decision: string }) => [
          id,
          decision,
        ]),
    );
  }

  const unchanged = {
    "cloudflare:queue-consumer:consumer:jobs": "noop",
    "cloudflare:queue-consumer:consumer:failed": "noop",
  };

  async function call<T>(...request: Parameters<typeof api>): Promise<T> {
    const { errors, result } = await api<T>(...request);
    expect(errors).toEqual([]);
    return result;
  }

  async function queueId(queue: keyof typeof names): Promise<string> {
    const found = (await queuesWithPrefix(project.scope)).find(
      ({ queue_name }) => queue_name === names[queue],
    );
    return found!.queue_id;
  }

  async function consumerOf(
    queue: keyof typeof names,
  ): Promise<StoredConsumer | undefined> {
    const consumers = await call<StoredConsumer[]>(
      "GET",
      `/queues/${await queueId(queue)}/consumers`,
    );
    expect(consumers.length).toBeLessThan(2);
    return consumers[0];
  }

  async function workerName(id: string): Promise<string> {
    const found = await project.workerNames();
    return found.find((name) => name.startsWith(`${project.scope}${id}-`))!;
  }

  beforeAll(() => {
    for (const id of ["first", "second"]) {
      project.write(
        `runtime/${id}.ts`,
        `
        import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";

        export const ${id} = $worker({ id: "${id}", compatibilityDate: "2026-10-12" });

        export default {
          async queue(batch) {
            batch.ackAll();
          },
        } satisfies WorkerHandler<typeof ${id}>;
        `,
      );
    }
  });

  let jobsConsumer: string;

  it("creates a consumer with each setting for a new Worker, and one with the defaults for HTTP clients", async () => {
    writeProject({
      jobs: { ...worker("first"), ...settings },
      failed: { Type: "http_pull" },
    });
    await project.notation("deploy");

    const jobs = (await consumerOf("jobs"))!;
    jobsConsumer = jobs.consumer_id;
    expect(jobs).toMatchObject({
      type: "worker",
      script: await workerName("first"),
      dead_letter_queue: names.failed,
      settings: {
        batch_size: 1,
        max_retries: 0,
        retry_delay: 86_400,
        max_concurrency: 250,
        max_wait_time_ms: 0,
      },
    });
    const failed = (await consumerOf("failed"))!;
    expect(failed.type).toBe("http_pull");
    expect(failed.dead_letter_queue).toBeUndefined();
    expect(failed.settings).toMatchObject({
      batch_size: 10,
      max_retries: 3,
      retry_delay: 0,
      visibility_timeout_ms: 30_000,
    });
  });

  it("plans no change after the deploy, also when the code sets the defaults", async () => {
    expect(await decisions()).toEqual(unchanged);

    writeProject({
      jobs: { ...worker("first"), ...settings },
      failed: {
        Type: "http_pull",
        DeadLetterQueue: null,
        BatchSize: 10,
        MaxRetries: 3,
        RetryDelay: 0,
        VisibilityTimeoutMs: 30_000,
      },
    });
    expect(await decisions()).toEqual(unchanged);
  });

  it("changes the settings in place, and resets those that are removed from the code", async () => {
    writeProject({
      jobs: { ...worker("first"), BatchSize: 100 },
      failed: { ...pull, BatchSize: 100, MaxRetries: 100 },
    });
    await project.notation("deploy");

    const jobs = (await consumerOf("jobs"))!;
    expect(jobs.consumer_id).toBe(jobsConsumer);
    expect(jobs.dead_letter_queue).toBeUndefined();
    expect(jobs.settings).toEqual({
      batch_size: 100,
      max_retries: 3,
      retry_delay: 0,
      max_wait_time_ms: 5000,
    });
    expect((await consumerOf("failed"))!.settings).toMatchObject({
      batch_size: 100,
      max_retries: 100,
      visibility_timeout_ms: 43_200_000,
    });
    expect(await decisions()).toEqual(unchanged);
  });

  it("sets back what changes outside notation, and creates a deleted consumer again", async () => {
    const [jobs, failed] = [await queueId("jobs"), await queueId("failed")];
    await call("PUT", `/queues/${jobs}/consumers/${jobsConsumer}`, {
      type: "worker",
      script_name: await workerName("first"),
      dead_letter_queue: names.failed,
      settings: { batch_size: 100, max_concurrency: 7 },
    });
    const pullConsumer = (await consumerOf("failed"))!.consumer_id;
    await call("DELETE", `/queues/${failed}/consumers/${pullConsumer}`);
    expect(await decisions()).toEqual({
      "cloudflare:queue-consumer:consumer:jobs": "drift-update",
      "cloudflare:queue-consumer:consumer:failed": "drift-recreate",
    });

    await project.notation("deploy");

    const restored = (await consumerOf("jobs"))!;
    expect(restored.consumer_id).toBe(jobsConsumer);
    expect(restored.dead_letter_queue).toBeUndefined();
    expect(restored.settings).not.toHaveProperty("max_concurrency");
    expect((await consumerOf("failed"))!.settings.batch_size).toBe(100);
    expect(await decisions()).toEqual(unchanged);
  });

  it("doesn't take over or delete a consumer that it didn't create", async () => {
    writeProject({ jobs: { ...worker("first"), BatchSize: 100 } });
    await project.notation("deploy");
    expect(await consumerOf("failed")).toBeUndefined();
    const consumers = `/queues/${await queueId("failed")}/consumers`;
    const theirs = await call<StoredConsumer>("POST", consumers, {
      type: "http_pull",
    });

    writeProject({
      jobs: { ...worker("first"), BatchSize: 100 },
      failed: pull,
    });
    await expect(project.notation("deploy")).rejects.toThrow(
      /already has a consumer, and a queue can have only one/,
    );

    writeProject({ jobs: { ...worker("first"), BatchSize: 100 } });
    await project.notation("deploy");
    expect((await consumerOf("failed"))!.consumer_id).toBe(theirs.consumer_id);
    await call("DELETE", `${consumers}/${theirs.consumer_id}`);
  });

  it("moves the queue to another Worker and deletes the first one, then switches to HTTP pull", async () => {
    // Notation deploys each Worker in the runtime folder.
    rmSync(path.join(project.root, "runtime/first.ts"));
    writeProject({ jobs: { ...worker("second"), ...deadLetters } }, ["second"]);
    await project.notation("deploy");

    // The list can show a deleted Worker for a short while.
    await expect
      .poll(() => workerName("first"), { timeout: 60_000, interval: 3_000 })
      .toBeUndefined();
    expect(await consumerOf("jobs")).toMatchObject({
      type: "worker",
      script: await workerName("second"),
      dead_letter_queue: names.failed,
    });

    writeProject({ jobs: { ...pull, ...deadLetters } }, ["second"]);
    await project.notation("deploy");

    expect(await consumerOf("jobs")).toMatchObject({
      type: "http_pull",
      dead_letter_queue: names.failed,
    });
  });

  it("deletes the consumer before it replaces the dead-letter queue, and creates it again", async () => {
    const before = await queueId("failed");
    // Cloudflare refuses to delete the dead-letter queue of a consumer.
    expect(await api("DELETE", `/queues/${before}`)).toMatchObject({
      status: 400,
      errors: [{ code: 11005 }],
    });

    const override = [
      "--override-loss-protection",
      "cloudflare:queue:queue:failed",
    ];
    const { nodes } = (await project.plan([
      "--replace",
      "cloudflare:queue:queue:failed",
      ...override,
    ])) as { nodes: { id: string; instanceHash: string }[] };
    const { instanceHash } = nodes.find(
      ({ id }) => id === "cloudflare:queue:queue:failed",
    )!;
    await project.notation([
      "deploy",
      "--replace",
      `cloudflare:queue:queue:failed@${instanceHash}`,
      ...override,
    ]);

    expect(await queueId("failed")).not.toBe(before);
    expect((await consumerOf("jobs"))!.dead_letter_queue).toBe(names.failed);
  });

  it("deletes the consumer with the queues and the Worker on destroy", async () => {
    await project.notation("destroy");

    expect(await queuesWithPrefix(project.scope)).toEqual([]);
    await expect
      .poll(() => project.workerNames(), { timeout: 60_000, interval: 3_000 })
      .toEqual([]);
  });
});
