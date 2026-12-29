import { readFileSync } from "node:fs";
import { credentialSourceResource, resource } from "@notation/resource";
import * as v from "valibot";
import { expect, it, vi } from "vitest";
import { createPlan } from "../../src/planner";
import { createRuntime } from "../helpers/deployment-runtime";
import {
  deploymentHoldStore,
  legacyResourceStore,
  resourceStateStore,
} from "../../src/durable/stores";

// SQLite rows from a deploy at 209bef6f with sqs.Queue and kv.KVNamespace.
// The providers returned a fake URL, ARN and namespace ID.
const before = readFileSync(
  new URL("./resource-ids-v1.json", import.meta.url),
  "utf8",
);
const queueId = "aws:sqs-queue:orders";
const namespaceId = "cloudflare:kv-namespace:orders";

const aws = async () => ({
  region: () => "us-west-2",
  accountId: async () => "123456789012",
});

function app(rows = before, dryRun = false) {
  const write = vi.fn(async () => {});
  const operations = { update: write, delete: write };
  const param = {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  } as const;
  const computed = {
    ...param,
    propertyType: "computed",
    primaryKey: true,
  } as const;
  const Queue = resource<{
    Key: { QueueUrl: string };
    CreateParams: { QueueName: string; VisibilityTimeout: number };
    UpdateParams: { VisibilityTimeout: number };
    ReadResult: { QueueArn: string };
  }>({
    type: "aws/sqs/Queue",
    deletes: false,
    provider: "@notation/aws/resources",
  })
    .defineSchema({
      QueueName: { ...param, immutable: true, physicalName: { maxLength: 80 } },
      VisibilityTimeout: { ...param, value: v.number() },
      QueueUrl: computed,
      QueueArn: { ...param, propertyType: "computed" },
    } as const)
    .defineOperations({
      ...operations,
      create: async () => {
        await write();
        return { QueueUrl: "unexpected" };
      },
    });
  const Namespace = resource<{
    Key: { NamespaceId: string };
    CreateParams: { AccountId: string; Title: string };
    UpdateParams: { Title: string };
    ReadResult: {};
  }>({
    type: "cloudflare/kv/KVNamespace",
    deletes: false,
    provider: "@notation/cloudflare/resources",
  })
    .defineSchema({
      AccountId: { ...param, immutable: true },
      Title: param,
      NamespaceId: computed,
    } as const)
    .defineOperations({
      ...operations,
      create: async () => {
        await write();
        return { NamespaceId: "unexpected" };
      },
    });
  const queue = new Queue("sqs-queue:orders", {
    config: { VisibilityTimeout: 45 },
  });
  const namespace = new Namespace("orders", {
    config: { AccountId: "abc", Title: queue.outputRef("QueueName") },
  });
  const emit = vi.fn();
  const resources = [queue, namespace];
  const runtime = createRuntime(resources, "shop:prod", { emit, dryRun, aws });
  seed(runtime, rows);
  // A previous process can have died without releasing the deployment.
  if (rows !== before) runtime.advance(120_000);
  const plan = () =>
    createPlan({
      resources,
      state: runtime.state,
      aws,
      app: "shop",
      stage: "prod",
      driftDetection: false,
    });
  return { runtime, write, emit, plan };
}

function seed(runtime: ReturnType<typeof createRuntime>, rows: string) {
  runtime.database
    .query(
      `INSERT INTO stores (instance_id,store_name,store_id,version,state)
     SELECT value->>'instance_id', value->>'store_name', value->>'store_id', value->>'version', value->>'state' FROM json_each($rows)`,
    )
    .run({ $rows: rows });
}

it("keeps the deployed resources after interruption at every SQLite write of the upgrade", async () => {
  const { runtime, emit, write } = app();
  try {
    const db = runtime.database;
    db.query("CREATE TABLE checkpoints (rows TEXT)").run();
    for (const operation of ["INSERT", "UPDATE", "DELETE"]) {
      db.query(
        `CREATE TRIGGER capture_${operation} AFTER ${operation} ON stores BEGIN
        INSERT INTO checkpoints SELECT json_group_array(json_object(
          'instance_id',instance_id,'store_name',store_name,'store_id',store_id,
          'version',version,'state',state)) FROM stores;
      END`,
      ).run();
    }
    await runtime.run("upgrade");
    expect(write).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "reconciler.state.renaming",
        level: "info",
        count: 2,
      }),
    );
    const checkpoints = db.query("SELECT rows FROM checkpoints").all() as {
      rows: string;
    }[];
    expect(checkpoints.length).toBeGreaterThan(8);
    for (const { rows } of checkpoints) {
      const restart = app(rows);
      const { state, storeClient } = restart.runtime;
      try {
        const plan = await restart.plan();
        expect(plan.nodes.map(({ id, decision }) => [id, decision])).toEqual([
          [queueId, "noop"],
          [namespaceId, "noop"],
        ]);
        expect(await restart.runtime.run("restart")).toMatchObject({
          status: "completed",
        });
        await restart.runtime.run("again");
        expect(restart.write).not.toHaveBeenCalled();
        expect(await state.get(namespaceId)).toMatchObject({
          dependsOn: [queueId],
          output: { NamespaceId: "123", Title: "shop--prod--orders-ee3ee970" },
        });
        expect(await state.get(queueId)).toMatchObject({
          params: { QueueName: "shop--prod--orders-ee3ee970" },
          output: { QueueUrl: "https://example.test/orders" },
        });
        const legacy = await storeClient.listStores(legacyResourceStore);
        expect(legacy).toEqual([state.storeId(":notation:resource-ids")]);
        const marker = await storeClient
          .store(legacyResourceStore, legacy[0]!)
          .get();
        expect(marker.state).toMatchObject({ format: 2, phase: "ready" });
        expect(marker.state).not.toHaveProperty("provider");
      } finally {
        restart.runtime.close();
      }
    }
  } finally {
    runtime.close();
  }
});

it("renames pending, retired and credential references without changing user strings", async () => {
  const { runtime } = app();
  const { state, storeClient } = runtime;
  try {
    const store = storeClient.store(
      legacyResourceStore,
      state.storeId("orders"),
    );
    const record = (await store.get()).state!;
    const dependsOn = ["sqs-queue:orders"];
    const marker = {
      $credential: {
        resource: dependsOn[0],
        name: "secret",
        version: "original",
      },
    };
    await store.update(() => ({
      ...record,
      pendingUpdate: { dependsOn, fields: ["Title"], deletes: "rows" },
      pendingDelete: true,
      needsRead: true,
      config: { label: dependsOn[0], nested: [marker] },
      retired: [
        {
          config: {},
          output: { marker },
          params: {},
          dependsOn,
          retiredAt: record.lastOperationAt,
          mayLose: "rows",
        },
      ],
    }));
    const projected = await state.get(namespaceId);
    const lease = runtime.lease("upgrade");
    await storeClient
      .store(deploymentHoldStore, state.deploymentId)
      .update(() => ({
        // As a run that v0.40 started leaves it.
        holder: {
          executionId: lease.executionId,
          expiresAt: lease.clock() + lease.duration,
        },
      }));
    await state.upgrade(lease);
    const hold = await storeClient
      .store(deploymentHoldStore, state.deploymentId)
      .get();
    expect(hold.state).toMatchObject({ version: 2 });
    await lease.release();
    const persisted = await state.get(namespaceId);
    const expected = {
      $credential: { ...marker.$credential, resource: queueId },
    };
    expect(persisted).toMatchObject({
      pendingUpdate: {
        dependsOn: [queueId],
        fields: ["Title"],
        deletes: "rows",
      },
      pendingDelete: true,
      needsRead: true,
      config: { label: dependsOn[0], nested: [expected] },
      retired: [
        {
          dependsOn: [queueId],
          output: { marker: expected },
          mayLose: "rows",
        },
      ],
    });
    expect({ ...projected, version: persisted?.version }).toEqual(persisted);
  } finally {
    runtime.close();
  }
});

it("keeps both records if a destination already contains different data", async () => {
  const { runtime, write } = app();
  const { state, storeClient } = runtime;
  try {
    const source = storeClient.store(
      legacyResourceStore,
      state.storeId("orders"),
    );
    const original = (await source.get()).state!;
    const target = storeClient.store(
      resourceStateStore,
      state.storeId(namespaceId),
    );
    await target.update(() => ({
      ...original,
      id: namespaceId,
      output: { NamespaceId: "another" },
    }));
    await expect(runtime.run("conflict")).rejects.toThrow(
      /differs from the original/,
    );
    expect((await source.get()).state).toEqual(original);
    expect((await target.get()).state?.output.NamespaceId).toBe("another");
    expect(write).not.toHaveBeenCalled();
  } finally {
    runtime.close();
  }
});

it("leaves the old CLI able to use the state after a dry run", async () => {
  const { runtime, write } = app(before, true);
  const { state, storeClient } = runtime;
  try {
    await runtime.run("preview");
    expect(write).not.toHaveBeenCalled();
    const hold = await storeClient
      .store(deploymentHoldStore, state.deploymentId)
      .get();
    expect(hold.state).toEqual({ holder: null });
    expect(
      (
        await storeClient
          .store(legacyResourceStore, state.storeId("orders"))
          .get()
      ).state?.id,
    ).toBe("orders");
    expect(
      (
        await storeClient
          .store(legacyResourceStore, state.storeId(":notation:resource-ids"))
          .get()
      ).state,
    ).toBeNull();
  } finally {
    runtime.close();
  }
});

it("preserves the decision for an old source and separates sources with the same name", async () => {
  const source = (provider: string) =>
    credentialSourceResource<{
      Params: { key: string; version: string };
      Value: string;
    }>({ type: "std/sources/Env", provider })
      .defineSchema({
        key: { propertyType: "param", presence: "required", value: v.string() },
        version: {
          propertyType: "param",
          presence: "required",
          value: v.string(),
        },
        revision: {
          propertyType: "computed",
          presence: "required",
          value: v.string(),
        },
        value: { propertyType: "credential", value: v.string() },
      } as const)
      .defineOperations({
        read: async ({ version }) => ({ revision: version }),
        loadCredential: async () => {
          throw new Error("unexpected load");
        },
      });
  const Env = source("@notation/std/resources");
  const Other = source("@acme/vault/resources");
  const config = { key: "EXAMPLE_KEY", version: "one" };
  const env = new Env("api:key", { config });
  const other = new Other("api:key", { config });
  const emit = vi.fn();
  const runtime = createRuntime([env, other], "shop:prod", { emit });
  try {
    seed(
      runtime,
      readFileSync(new URL("./source-v1.json", import.meta.url), "utf8"),
    );
    await runtime.run("upgrade");
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "reconciler.deploy.decision",
        resourceId: "std:env:api:key",
        decision: "noop",
      }),
    );
    const version = async (id: string) => {
      const value = (await runtime.state.get(id))!.output.value as {
        $credential: { resource: string; version: string };
      };
      expect(value.$credential.resource).toBe(id);
      return value.$credential.version;
    };
    expect(await version(env.id)).not.toEqual(await version(other.id));
  } finally {
    runtime.close();
  }
});

it("refuses an unknown state format before planning or writing anything", async () => {
  const { runtime, plan, write } = app();
  try {
    runtime.database
      .query(
        "UPDATE stores SET store_id=$id, state=$state WHERE store_id=$source",
      )
      .run({
        $id: runtime.state.storeId(":notation:resource-ids"),
        $state: JSON.stringify({ format: 3, phase: "ready" }),
        $source: runtime.state.storeId("orders"),
      });
    await expect(plan()).rejects.toThrow(/Unsupported resource ID format/);
    await expect(runtime.run("future")).rejects.toThrow(
      /Unsupported resource ID format/,
    );
    expect(write).not.toHaveBeenCalled();
  } finally {
    runtime.close();
  }
});
