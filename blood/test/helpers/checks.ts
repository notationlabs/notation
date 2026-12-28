import { expect } from "vitest";
import type { PlanNode, Project, StateRecord } from "./project";

export type Engine = "blood" | "typescript";
export const engines: Engine[] = ["blood", "typescript"];
export const using = (engine: Engine) => ["--engine", engine];

/** The changes in a plan, such as `update sqs-queue:jobs`. */
export function changes(nodes: PlanNode[]): string[] {
  return nodes
    .filter((node) => node.decision !== "noop")
    .map((node) => `${node.decision} ${node.id}`)
    .sort();
}

/** The names of the cloud's resources, as `FakeCloud.inventory` gives them. */
export function recordedInventory(records: StateRecord[]): string[] {
  return records
    .filter(({ type }) => type !== "std/fs/File")
    .map(({ type, output }) => {
      switch (type) {
        case "aws/sqs/Queue":
          return `sqs ${output.QueueUrl}`;
        case "aws/eventBridge/EventBus":
          return `bus ${output.Name}`;
        case "cloudflare/artifacts/ArtifactsNamespace":
          return `artifacts ${output.Namespace}`;
        case "cloudflare/vectorize/VectorizeIndex":
          return `index ${output.IndexName}`;
        case "cloudflare/workers/WorkerScript":
          return `worker ${output.ScriptName}`;
        case "cloudflare/workflows/Workflow":
          return `workflow ${output.WorkflowName}`;
        case "cloudflare/d1/D1Database":
          return `database ${output.DatabaseId}`;
        case "cloudflare/d1/D1DatabaseTags":
          return `database tags ${output.DatabaseId}`;
        case "cloudflare/kv/KVNamespace":
          return `namespace ${output.NamespaceId}`;
        case "cloudflare/kv/KVValue":
          return `key ${output.NamespaceId} ${output.Key}`;
        case "cloudflare/queues/QueueTags":
          return `queue tags ${output.QueueId}`;
        case "cloudflare/queues/QueueConsumer":
          return `consumer ${output.ConsumerId}`;
        case "cloudflare/queues/Queue":
          return `queue ${output.QueueId}`;
        case "cloudflare/r2/R2Bucket":
          return `bucket ${output.BucketName}`;
      }
      throw new Error(`No key for ${type}`);
    })
    .sort();
}

/**
 * The code, the state and the cloud agree. The state has no unfinished work,
 * the cloud has no resource that the state doesn't know, and both engines
 * have nothing left to do.
 */
export async function expectSettled(
  project: Project,
  app = "",
  planners: Engine[] = engines,
): Promise<void> {
  const records = project.records();
  expect(
    records.filter(
      (record) =>
        record.lastOperation === "creating" ||
        record.needsRead ||
        record.pendingUpdate ||
        record.retired?.length,
    ),
    "unfinished records",
  ).toEqual([]);
  expect(project.cloud.inventory(), "resources in the cloud").toEqual(
    recordedInventory(records),
  );
  expect(project.holder(), "holder of the deployment").toBeNull();
  for (const engine of planners) {
    const nodes = await project.plan(app, ...using(engine));
    expect(changes(nodes), `changes left for ${engine}`).toEqual([]);
    expect(nodes.map((node) => node.id).sort()).toEqual(
      records.map((record) => record.id).sort(),
    );
  }
  expect(project.cloud.unknown, "calls the fake cloud lacks").toEqual([]);
}
