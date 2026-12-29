import { expect, it } from "vitest";
import {
  api,
  bucketsWithPrefix,
  describeE2e,
  queuesWithPrefix,
  useProject,
  type AccountQueue,
} from "../e2e";

describeE2e("Queue", () => {
  const project = useProject();
  const names = {
    jobs: `${project.scope}jobs`,
    renamed: `${project.scope}renamed`,
    // The longest name that Cloudflare accepts.
    eu: `${project.scope}eu-`.padEnd(63, "0"),
    theirs: `${project.scope}theirs`,
  };
  const uploads = `${project.scope}uploads`;

  const settings = {
    DeliveryDelay: 86_400,
    DeliveryPaused: true,
    MessageRetentionPeriod: 60,
  };

  type Config = { QueueName: string } & Record<string, unknown>;

  function writeProject(
    queues: Record<string, Config>,
    { notify = false } = {},
  ) {
    project.write(
      "infra/main.ts",
      `
      import { queues, r2 } from "@notation/cloudflare/resources";

      ${Object.entries(queues)
        .map(
          ([id, config]) =>
            `const ${id} = new queues.Queue("queue:${id}", { config: ${JSON.stringify(config)} });`,
        )
        .join("\n")}
      ${
        notify
          ? `
      const bucket = new r2.R2Bucket("bucket", { config: { BucketName: "${uploads}", Jurisdiction: "default", StorageClass: "Standard" } });
      new r2.R2EventNotification("notify", { config: { QueueId: jobs.outputRef("QueueId"), Rules: [{ Actions: ["PutObject"] }] }, dependencies: { bucket } });`
          : ""
      }
      `,
    );
  }

  async function decisions(): Promise<Record<string, string>> {
    const plan = await project.plan();
    return Object.fromEntries(
      plan.nodes.map((node: { id: string; decision: string }) => [
        node.id,
        node.decision,
      ]),
    );
  }

  async function queueNamed(name: string): Promise<AccountQueue> {
    const found = (await queuesWithPrefix(project.scope)).filter(
      (queue) => queue.queue_name === name,
    );
    expect(found).toHaveLength(1);
    return found[0]!;
  }

  const eu = { QueueName: names.eu, Jurisdiction: "eu", ...settings };
  let jobsId: string;

  it("creates a queue with Cloudflare's defaults, and one with each setting", async () => {
    writeProject({ jobs: { QueueName: names.jobs }, eu });
    await project.notation("deploy");

    const jobs = await queueNamed(names.jobs);
    jobsId = jobs.queue_id;
    expect(jobs.jurisdiction).toBeUndefined();
    expect(jobs.settings).toMatchObject({ delivery_delay: 0 });
    expect(await queueNamed(names.eu)).toMatchObject({
      jurisdiction: "eu",
      settings: {
        delivery_delay: 86_400,
        delivery_paused: true,
        message_retention_period: 60,
      },
    });
  });

  it("plans no change after the deploy, also when the code sets the defaults", async () => {
    expect(await decisions()).toEqual({
      "cloudflare:queue:queue:jobs": "noop",
      "cloudflare:queue:queue:eu": "noop",
    });

    writeProject({
      jobs: {
        QueueName: names.jobs,
        DeliveryDelay: 0,
        DeliveryPaused: false,
      },
      eu,
    });
    expect(await decisions()).toEqual({
      "cloudflare:queue:queue:jobs": "noop",
      "cloudflare:queue:queue:eu": "noop",
    });
  });

  it("renames a queue in place, and resets the settings that are removed from the code", async () => {
    const before = await queueNamed(names.eu);
    const defaults = (await queueNamed(names.jobs)).settings;
    writeProject({
      jobs: { QueueName: names.renamed, ...settings },
      eu: { QueueName: names.eu, Jurisdiction: "eu" },
    });
    await project.notation("deploy");

    expect(await queueNamed(names.renamed)).toMatchObject({
      queue_id: jobsId,
      settings: {
        delivery_delay: 86_400,
        delivery_paused: true,
        message_retention_period: 60,
      },
    });
    const after = await queueNamed(names.eu);
    expect(after).toMatchObject({
      queue_id: before.queue_id,
      jurisdiction: "eu",
    });
    expect(after.settings).toEqual(defaults);
    expect(await decisions()).toEqual({
      "cloudflare:queue:queue:jobs": "noop",
      "cloudflare:queue:queue:eu": "noop",
    });
  });

  it("sets back settings that change outside notation, and creates a deleted queue again", async () => {
    const { queue_id: euId } = await queueNamed(names.eu);
    const changed = await api("PATCH", `/queues/${jobsId}`, {
      settings: { delivery_delay: 7, message_retention_period: 90 },
    });
    expect(changed.errors).toEqual([]);
    expect((await api("DELETE", `/queues/${euId}`)).errors).toEqual([]);
    expect(await decisions()).toEqual({
      "cloudflare:queue:queue:jobs": "drift-update",
      "cloudflare:queue:queue:eu": "drift-recreate",
    });

    await project.notation("deploy");

    expect(await queueNamed(names.renamed)).toMatchObject({
      queue_id: jobsId,
      settings: { delivery_delay: 86_400, message_retention_period: 60 },
    });
    expect((await queueNamed(names.eu)).queue_id).not.toBe(euId);
  });

  it("doesn't take over a queue that has the name, on create or on rename", async () => {
    const theirs = await api<{ queue_id: string }>("POST", "/queues", {
      queue_name: names.theirs,
    });
    expect(theirs.errors).toEqual([]);
    const { queue_id } = theirs.result;
    let deleted = false;
    const deleteTheirs = async () => {
      if (deleted) return;
      expect((await api("DELETE", `/queues/${queue_id}`)).errors).toEqual([]);
      deleted = true;
    };
    project.onCleanup(deleteTheirs);
    const jobs = { QueueName: names.renamed };
    const taken = new RegExp(`already has a queue named ${names.theirs}`);

    writeProject({ jobs, theirs: { QueueName: names.theirs } });
    await expect(project.notation("deploy")).rejects.toThrow(taken);
    writeProject({ jobs: { QueueName: names.theirs } });
    await expect(project.notation("deploy")).rejects.toThrow(taken);

    expect((await queueNamed(names.theirs)).queue_id).toBe(queue_id);
    expect((await queueNamed(names.renamed)).queue_id).toBe(jobsId);
    await deleteTheirs();
  });

  it("gives the queue's ID to R2 event notification rules, and moves them when the queue is replaced", async () => {
    const rulesOf = (queueId: string) =>
      api<{ rules: { actions: string[] }[] }>(
        "GET",
        `/event_notifications/r2/${uploads}/configuration/queues/${queueId}`,
        undefined,
        { "cf-r2-jurisdiction": "default" },
      );
    writeProject({ jobs: { QueueName: names.jobs } }, { notify: true });
    await project.notation("deploy");

    expect((await queueNamed(names.jobs)).queue_id).toBe(jobsId);
    expect((await rulesOf(jobsId)).result.rules).toMatchObject([
      { actions: ["PutObject"] },
    ]);
    // Cloudflare refuses to delete a queue that has rules.
    expect(await api("DELETE", `/queues/${jobsId}`)).toMatchObject({
      status: 400,
      errors: [{ code: 11017 }],
    });

    const override = [
      "--override-loss-protection",
      "cloudflare:queue:queue:jobs",
    ];
    const { nodes } = (await project.plan([
      "--replace",
      "cloudflare:queue:queue:jobs",
      ...override,
    ])) as { nodes: { id: string; instanceHash: string }[] };
    const { instanceHash } = nodes.find(
      ({ id }) => id === "cloudflare:queue:queue:jobs",
    )!;
    await project.notation([
      "deploy",
      "--replace",
      `cloudflare:queue:queue:jobs@${instanceHash}`,
      ...override,
    ]);

    const { queue_id } = await queueNamed(names.jobs);
    expect(queue_id).not.toBe(jobsId);
    expect((await rulesOf(queue_id)).result.rules).toMatchObject([
      { actions: ["PutObject"] },
    ]);
  });

  it("deletes the queues and the bucket on destroy", async () => {
    await project.notation("destroy");

    expect(await queuesWithPrefix(project.scope)).toEqual([]);
    expect(await bucketsWithPrefix(project.scope)).toEqual([]);
  });
});
