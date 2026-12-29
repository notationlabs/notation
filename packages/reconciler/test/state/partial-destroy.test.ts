import { readFileSync } from "node:fs";
import { resource } from "@notation/resource";
import * as v from "valibot";
import { expect, it, vi } from "vitest";
import { reviewChanges, type RunApproval } from "../../src/approval";
import type { ReconcilerEvent } from "../../src/events";
import { RunReporter } from "../../src/run";
import { createRuntime } from "../helpers/deployment-runtime";

const [row] = JSON.parse(
  readFileSync(new URL("./resource-ids-v1.json", import.meta.url), "utf8"),
);

function queueIn(region: string) {
  const remove = vi.fn(async () => {});
  const param = {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  } as const;
  const Queue = resource<any>({
    type: "aws/sqs/Queue",
    deletes: "messages",
    provider: "@notation/aws/resources",
  })
    .defineSchema({
      QueueName: { ...param, immutable: true },
      VisibilityTimeout: { ...param, value: v.number() },
      QueueUrl: { ...param, propertyType: "computed", primaryKey: true },
      QueueArn: { ...param, propertyType: "computed" },
    } as any)
    .defineOperations({
      create: async () => ({ QueueUrl: "unexpected" }),
      delete: remove,
    } as any) as any;
  const queue = new Queue("sqs-queue:orders", {
    config: { QueueName: "orders", VisibilityTimeout: 45 },
  });
  const aws = async () => ({
    region: () => region,
    accountId: async () => "123456789012",
  });
  return { resources: [queue], aws, remove };
}

it("reports the delete of an old copy when the current one is in another region", async () => {
  const { resources, aws, remove } = queueIn("us-west-2");
  const record = JSON.parse(row.state);
  const output = { ...record.output };
  record.output.QueueArn = output.QueueArn.replace("us-west-2", "us-east-1");
  record.output.QueueUrl = "https://example.test/current";
  record.retired = [
    {
      config: record.config,
      params: record.params,
      output,
      dependsOn: [],
      retiredAt: "2026-01-01",
    },
  ];

  const events: ReconcilerEvent[] = [];
  const reporter = new RunReporter("destroy", (event) => {
    events.push(event);
  });
  let approval: RunApproval | undefined;
  const runtime = createRuntime(resources, "shop:prod", {
    aws,
    reporter,
    emit: reporter.emit,
    get approval() {
      return approval;
    },
  });
  try {
    runtime.database
      .query(
        `INSERT INTO stores (instance_id,store_name,store_id,version,state)
         VALUES ($instance_id,$store_name,$store_id,$version,$state)`,
      )
      .run({
        $instance_id: row.instance_id,
        $store_name: row.store_name,
        $store_id: row.store_id,
        $version: row.version,
        $state: JSON.stringify(record),
      });
    const { state } = runtime;
    ({ approval } = await reviewChanges("destroy", {
      resources,
      state,
      app: "shop",
      stage: "prod",
      deploymentId: state.deploymentId,
      aws,
    }));
    await reporter.start(resources, state);
    const error = await runtime.destroy("partial").catch((error) => error);
    expect(error.message).toContain("us-east-1");
    expect(remove).toHaveBeenCalledTimes(1);

    reporter.setRecords(await state.values());
    const result = await reporter.finish("failed", error);
    expect(result.resources).toEqual([
      expect.objectContaining({
        id: "aws:sqs-queue:orders",
        outcome: "kept",
        oldCopy: "deleted",
      }),
    ]);
  } finally {
    runtime.close();
  }
});
