import { expect, it } from "vitest";
import {
  api,
  bucketsWithPrefix,
  describeE2e,
  runPrefix,
  useProject,
} from "../e2e";

type StoredRule = {
  ruleId: string;
  actions: string[];
  prefix: string;
  suffix: string;
  description?: string;
};

describeE2e("R2EventNotification", () => {
  const project = useProject();
  const uploads = `${project.scope}uploads`;
  const archive = `${project.scope}archive`;

  /** The ID of each queue, as `POST queues` returns it. */
  const queues = { jobs: "", audit: "", theirs: "", gone: "" };
  type QueueName = keyof typeof queues;

  // Values that Cloudflare could store in another form, and rules and actions
  // in another order than the standard form.
  const unusual = [
    {
      Actions: ["PutObject", "CompleteMultipartUpload", "CopyObject"],
      Prefix: " É e\u0301//*",
      Suffix: "\u{1f600}\n%20",
      Description: ` <&>"'\\ `,
    },
    { Actions: ["LifecycleDeletion", "DeleteObject"], Prefix: "", Suffix: "" },
    {
      Actions: ["AbortMultipartUpload"],
      Prefix: "é".repeat(512),
      Suffix: "x".repeat(1024),
      Description: "",
    },
  ];
  const simple = [{ Actions: ["PutObject"], Prefix: "in/" }];

  type Notification = {
    bucket: "uploads" | "archive";
    queue: QueueName;
    rules: object[];
    queueId?: string;
  };

  function writeProject(notifications: Notification[]) {
    const bucket = (id: string, name: string, jurisdiction: string) =>
      `const ${id} = new r2.R2Bucket("bucket:${id}", { config: { BucketName: ${JSON.stringify(name)}, Jurisdiction: "${jurisdiction}", StorageClass: "Standard" } });`;
    project.write(
      "infra/main.ts",
      `
      import { r2 } from "@notation/cloudflare/resources";

      ${bucket("uploads", uploads, "default")}
      ${bucket("archive", archive, "eu")}
      ${notifications
        .map(
          ({ bucket, queue, rules, queueId = queues[queue] }) =>
            `new r2.R2EventNotification("notify:${bucket}:${queue}", { config: { QueueId: "${queueId}", Rules: ${JSON.stringify(rules)} }, dependencies: { bucket: ${bucket} } });`,
        )
        .join("\n")}
      `,
    );
  }

  const configuration = (
    method: "GET" | "PUT" | "DELETE",
    bucket: string,
    queue: QueueName,
    {
      jurisdiction = "default",
      body,
    }: { jurisdiction?: string; body?: object } = {},
  ) =>
    api<{ rules: StoredRule[] }>(
      method,
      `/event_notifications/r2/${bucket}/configuration/queues/${queues[queue]}`,
      body,
      { "cf-r2-jurisdiction": jurisdiction },
    );

  async function rulesOf(
    bucket: string,
    queue: QueueName,
    jurisdiction?: string,
  ) {
    const { errors, result } = await configuration("GET", bucket, queue, {
      jurisdiction,
    });
    expect(errors).toEqual([]);
    return result.rules;
  }

  async function expectNoRules(bucket: string, queue: QueueName) {
    expect((await configuration("GET", bucket, queue)).status).toBe(404);
  }

  const deleteQueue = (queue: QueueName) =>
    api("DELETE", `/queues/${queues[queue]}`);

  async function decisions(): Promise<Record<string, string>> {
    const plan = await project.plan();
    return Object.fromEntries(
      plan.nodes.map((node: { id: string; decision: string }) => [
        node.id,
        node.decision,
      ]),
    );
  }

  it("creates the queues that the other tests use", async () => {
    // Runs after the deployment is destroyed, as Cloudflare refuses to delete
    // a queue that has rules.
    project.onCleanup(async () => {
      const left: string[] = [];
      for (const queue of Object.keys(queues) as QueueName[]) {
        if (!queues[queue]) continue;
        const { status, errors } = await deleteQueue(queue);
        if (errors.length > 0 && status !== 404) {
          left.push(`queue ${queues[queue]}: ${errors[0]!.message}`);
        }
      }
      expect(left).toEqual([]);
    });
    for (const queue of Object.keys(queues) as QueueName[]) {
      const { errors, result } = await api<{ queue_id: string }>(
        "POST",
        "/queues",
        { queue_name: `${runPrefix}-${queue}` },
      );
      expect(errors).toEqual([]);
      queues[queue] = result.queue_id;
    }
  });

  it("adds the rules of several queues of a bucket, and of a bucket in another jurisdiction", async () => {
    writeProject([
      { bucket: "uploads", queue: "jobs", rules: unusual },
      { bucket: "uploads", queue: "audit", rules: unusual },
      { bucket: "uploads", queue: "gone", rules: simple },
      { bucket: "archive", queue: "jobs", rules: simple },
    ]);
    await project.notation("deploy");

    for (const queue of ["jobs", "audit"] as const) {
      const rules = await rulesOf(uploads, queue);
      expect(rules).toHaveLength(3);
      expect(rules).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            actions: ["CompleteMultipartUpload", "CopyObject", "PutObject"],
            prefix: " É e\u0301//*",
            suffix: "\u{1f600}\n%20",
            description: ` <&>"'\\ `,
          }),
          expect.objectContaining({
            actions: ["DeleteObject", "LifecycleDeletion"],
            prefix: "",
            suffix: "",
          }),
          expect.objectContaining({
            actions: ["AbortMultipartUpload"],
            prefix: "é".repeat(512),
            suffix: "x".repeat(1024),
          }),
        ]),
      );
    }
    expect(await rulesOf(archive, "jobs", "eu")).toMatchObject([
      { actions: ["PutObject"], prefix: "in/", suffix: "" },
    ]);
  });

  it("plans no change after the deploy, also with the queue ID in another form", async () => {
    const dashed = queues.audit
      .toUpperCase()
      .replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
    writeProject([
      { bucket: "uploads", queue: "jobs", rules: unusual.toReversed() },
      { bucket: "uploads", queue: "audit", rules: unusual, queueId: dashed },
      { bucket: "uploads", queue: "gone", rules: simple },
      { bucket: "archive", queue: "jobs", rules: simple },
    ]);

    expect(await decisions()).toEqual({
      "cloudflare:r2-bucket:bucket:uploads": "noop",
      "cloudflare:r2-bucket:bucket:archive": "noop",
      "cloudflare:r2-event-notification:notify:uploads:jobs": "noop",
      "cloudflare:r2-event-notification:notify:uploads:audit": "noop",
      "cloudflare:r2-event-notification:notify:uploads:gone": "noop",
      "cloudflare:r2-event-notification:notify:archive:jobs": "noop",
    });
  });

  it("changes a rule and keeps the others, and deletes the rules of a removed resource", async () => {
    const before = await rulesOf(uploads, "jobs");
    writeProject([
      {
        bucket: "uploads",
        queue: "jobs",
        rules: [{ ...unusual[0], Description: "New" }, unusual[1]!],
      },
      { bucket: "uploads", queue: "gone", rules: simple },
    ]);
    expect(await decisions()).toMatchObject({
      "cloudflare:r2-event-notification:notify:uploads:jobs": "update",
    });
    await project.notation("deploy");

    const after = await rulesOf(uploads, "jobs");
    expect(after).toHaveLength(2);
    expect(after).toEqual(
      expect.arrayContaining([
        before.find((rule) => rule.actions.includes("DeleteObject")),
        expect.objectContaining({ description: "New" }),
      ]),
    );
    await expectNoRules(uploads, "audit");
    expect(
      (await configuration("GET", archive, "jobs", { jurisdiction: "eu" }))
        .status,
    ).toBe(404);
  });

  it("adds rules again that were deleted outside notation", async () => {
    expect((await configuration("DELETE", uploads, "jobs")).errors).toEqual([]);

    await project.notation("deploy");

    expect(await rulesOf(uploads, "jobs")).toHaveLength(2);
  });

  it("removes a resource whose queue was deleted outside notation", async () => {
    expect((await configuration("DELETE", uploads, "gone")).errors).toEqual([]);
    expect((await deleteQueue("gone")).errors).toEqual([]);
    // Cloudflare answers the read of a missing queue as for a queue without
    // rules. The code depends on whether the bucket has rules for other queues,
    // and only the bucket `uploads` has some.
    expect(await configuration("GET", uploads, "gone")).toMatchObject({
      status: 404,
      errors: [{ code: 11011 }],
    });
    expect(
      await configuration("GET", archive, "gone", { jurisdiction: "eu" }),
    ).toMatchObject({ status: 404, errors: [{ code: 11015 }] });
    expect(await decisions()).toMatchObject({
      "cloudflare:r2-event-notification:notify:uploads:gone": "drift-recreate",
    });
    writeProject([{ bucket: "uploads", queue: "jobs", rules: simple }]);

    await project.notation("deploy");

    expect(await rulesOf(uploads, "jobs")).toMatchObject([{ prefix: "in/" }]);
    expect(await decisions()).toEqual({
      "cloudflare:r2-bucket:bucket:uploads": "noop",
      "cloudflare:r2-bucket:bucket:archive": "noop",
      "cloudflare:r2-event-notification:notify:uploads:jobs": "noop",
    });
  });

  it("doesn't take over rules that were set outside notation", async () => {
    // Without this, destroy couldn't delete the bucket.
    const deleteTheirs = () => configuration("DELETE", uploads, "theirs");
    const rules = [{ actions: ["CopyObject"], prefix: "theirs/" }];
    expect(
      (await configuration("PUT", uploads, "theirs", { body: { rules } }))
        .errors,
    ).toEqual([]);
    try {
      writeProject([
        { bucket: "uploads", queue: "jobs", rules: simple },
        { bucket: "uploads", queue: "theirs", rules: simple },
      ]);

      await expect(project.notation("deploy")).rejects.toThrow(
        /already has event notification rules/,
      );

      expect(await rulesOf(uploads, "theirs")).toMatchObject(rules);
    } finally {
      expect((await deleteTheirs()).errors).toEqual([]);
    }
  });

  it("deletes the rules and buckets on destroy", async () => {
    await project.notation("destroy");

    expect(await bucketsWithPrefix(project.scope)).toEqual([]);
  });
});
