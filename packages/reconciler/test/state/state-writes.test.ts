import * as v from "valibot";
import { SqliteRuntime, createSqliteDb } from "@notation/durable/sqlite/node";
import { resource } from "../helpers/resources";
import { describe, expect, it } from "vitest";
import * as durable from "../../src/durable";
import { createRuntime } from "../helpers/deployment-runtime";
import {
  seedResourceState,
  recreateResourceState,
} from "../helpers/state-records";

describe("conditional state persistence", () => {
  it("rejects a state write whose snapshot another writer has moved past", async () => {
    const RaceResource = resource({
      type: "test/durable/write-race",
      deletes: false,
      provider: "test",
    })
      // Cast: a resource declared without API types constrains every schema
      // key to be a key of an `any` API schema, which no named key satisfies.
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async () => undefined,
        // Moves the store on between the workflow reading its snapshot and
        // persisting against it, which is what the conditional write guards.
        update: async () => {
          await runtime.storeClient.updateStore({
            definition: durable.resourceStateStore,
            id: runtime.state.storeId("raced"),
            updater: (draft: any) => {
              draft.lastOperationAt = "1999-01-01T00:00:00.000Z";
            },
          });
        },
        delete: async () => undefined,
      });
    const resources = [
      new RaceResource("raced", { config: { name: "before" } }),
    ];
    const runtime = createRuntime(resources, "write-race");

    await runtime.run("deploy-1");
    resources[0] = new RaceResource("raced", { config: { name: "after" } });

    await expect(runtime.run("deploy-2")).rejects.toMatchObject({
      name: "VersionConflict",
      message: expect.stringMatching(
        /^State version conflict for raced: expected 3, got 4\. The record changed after this deploy read it, .* Run the command again: a new deploy starts from the record as it is now$/,
      ),
    });
    // The losing write left the other writer's record intact.
    // Version 3 is the deploy's own write before the update.
    expect(await runtime.state.get("raced")).toMatchObject({
      version: 4,
      lastOperationAt: "1999-01-01T00:00:00.000Z",
    });
    runtime.close();
  });

  it("rejects a state removal whose snapshot another writer has moved past", async () => {
    const RaceResource = resource({
      type: "test/durable/delete-race",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        delete: async () => {
          await runtime.storeClient.updateStore({
            definition: durable.resourceStateStore,
            id: runtime.state.storeId("delete-raced"),
            updater: (draft: any) => {
              draft.lastOperationAt = "1999-01-01T00:00:00.000Z";
            },
          });
        },
      });
    const runtime = createRuntime(
      [new RaceResource("delete-raced")],
      "delete-race",
    );

    await runtime.run("deploy-1");
    await expect(runtime.destroy("destroy-1")).rejects.toMatchObject({
      name: "VersionConflict",
      // A conflict names the version the record moved to; only a genuinely
      // absent record may be reported as "missing".
      message: expect.stringMatching(
        /expected 2, got 3\. The record changed after/,
      ),
    });
    // State survives a removal that could not be proven safe.
    expect(await runtime.state.get("delete-raced")).toBeDefined();
    runtime.close();
  });

  // A record deleted and created again under the same ID starts back at the
  // version the workflow's snapshot was read at, so only the store's instance
  // ID tells the two records apart.
  it("rejects a state write whose record was deleted and created again", async () => {
    let recreatedInstanceId: string | undefined;
    const RaceResource = resource({
      type: "test/durable/write-recreate-race",
      deletes: false,
      provider: "test",
    })
      // Cast: see "rejects a state write whose snapshot another writer has
      // moved past".
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async () => undefined,
        update: async () => {
          recreatedInstanceId = await recreateResourceState(
            runtime.storeClient,
            runtime.state.storeId("recreated"),
            "recreated",
          );
        },
        delete: async () => undefined,
      });
    const resources = [
      new RaceResource("recreated", { config: { name: "before" } }),
    ];
    const runtime = createRuntime(resources, "write-recreate-race");

    await runtime.run("deploy-1");
    const original = await runtime.state.snapshot("recreated");
    resources[0] = new RaceResource("recreated", {
      config: { name: "after" },
    });

    await expect(runtime.run("deploy-2")).rejects.toMatchObject({
      name: "VersionConflict",
    });
    // The version alone would have let the write through: it is the one that
    // the deploy's own write before the update left.
    const current = await runtime.state.snapshot("recreated");
    expect(current).toMatchObject({
      instanceId: recreatedInstanceId,
      version: original!.version + 1,
      state: { lastOperationAt: "1999-01-01T00:00:00.000Z" },
    });
    expect(current!.instanceId).not.toBe(original!.instanceId);
    runtime.close();
  });

  it("rejects a state removal whose record was deleted and created again", async () => {
    let recreatedInstanceId: string | undefined;
    const RaceResource = resource({
      type: "test/durable/delete-recreate-race",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        delete: async () => {
          recreatedInstanceId = await recreateResourceState(
            runtime.storeClient,
            runtime.state.storeId("delete-recreated"),
            "delete-recreated",
          );
        },
      });
    const runtime = createRuntime(
      [new RaceResource("delete-recreated")],
      "delete-recreate-race",
    );

    await runtime.run("deploy-1");
    const original = await runtime.state.snapshot("delete-recreated");

    await expect(runtime.destroy("destroy-1")).rejects.toMatchObject({
      name: "VersionConflict",
    });
    // The record created after the snapshot was read survives.
    const current = await runtime.state.snapshot("delete-recreated");
    expect(current).toMatchObject({
      instanceId: recreatedInstanceId,
      version: original!.version,
      state: { lastOperationAt: "1999-01-01T00:00:00.000Z" },
    });
    expect(current!.instanceId).not.toBe(original!.instanceId);
    runtime.close();
  });
});

describe("deployment scoping", () => {
  it("scopes store listing to the exact deployment despite prefix-like IDs", async () => {
    const database = createSqliteDb({ path: ":memory:" });
    const storeClient = new SqliteRuntime(database).stores;
    const app = new durable.DurableStateBackend(storeClient, "app");
    const appBlue = new durable.DurableStateBackend(storeClient, "app:blue");

    await seedResourceState(storeClient, app.storeId("site"), "site");
    await seedResourceState(storeClient, appBlue.storeId("site"), "blue-site");

    // A deployment named "app:blue" falls inside a naive "app:" prefix scan;
    // encoding the deployment id is what keeps the two listings disjoint.
    expect((await app.values()).map((node) => node.id)).toEqual(["site"]);
    expect((await appBlue.values()).map((node) => node.id)).toEqual([
      "blue-site",
    ]);
    expect(await app.get("site")).toMatchObject({ id: "site" });
    expect(await appBlue.get("site")).toMatchObject({ id: "blue-site" });
    database.close();
  });
});
