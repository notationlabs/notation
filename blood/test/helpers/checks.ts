import { availableParallelism } from "node:os";
import { expect, test } from "vitest";
import type { PlanNode, Project, StateRecord } from "./project";

// Each check runs a few processes that mostly wait for one another.
const workers = Math.max(4, Math.floor(availableParallelism() / 2));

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
        case "cloudflare/tokens/AccountToken":
          return `token ${output.TokenId}`;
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
        record.pendingDelete ||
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

/** Runs checks side by side, and reports every one that fails. */
export async function forEach<T>(
  items: T[],
  label: (item: T) => string,
  check: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  const failures: Error[] = [];
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        try {
          await check(item);
        } catch (error) {
          failures.push(
            new Error(`${label(item)}\n${(error as Error).message}`),
          );
        }
      }
    }),
  );
  if (failures.length) {
    const messages = failures.map(({ message }) => message).join("\n\n");
    throw new AggregateError(
      failures,
      `${failures.length} of ${items.length} failed\n\n${messages}`,
    );
  }
}

export type KnownFault = { reason: string; error: RegExp };

/**
 * A test of a fault that we know about. It passes while `run` fails, and each
 * failure matches `error`. It fails when the fault is gone, so that someone
 * makes it a normal test.
 */
export function testKnownFault(
  name: string,
  { reason, error }: KnownFault,
  run: () => Promise<void>,
): void {
  test(`${name} (known fault: ${reason})`, async () => {
    const failure = await run().then(
      () => undefined,
      (thrown: Error) => thrown,
    );
    if (!failure) {
      throw new Error("This fault is gone. Replace testKnownFault with test.");
    }
    const failures: Error[] =
      failure instanceof AggregateError ? failure.errors : [failure];
    if (!failures.every(({ message }) => error.test(message))) throw failure;
  });
}
