import * as v from "valibot";
import {
  resource,
  type BaseResource,
  type ResourceGroupRef,
} from "../helpers/resources";
import { describe, expect, it, vi } from "vitest";
import * as durable from "../../src/durable";
import { createRuntime } from "../helpers/deployment-runtime";

describe("state from before groups had stable IDs", () => {
  const LegacyResource = resource({
    type: "test/durable/legacy-group",
    deletes: false,
    provider: "test",
  })
    // Cast: a resource declared without API types constrains every schema
    // key to be a key of an `any` API schema, which no named key satisfies.
    .defineSchema({
      name: { presence: "required", propertyType: "param", value: v.string() },
    } as any)
    .defineOperations({
      create: async () => undefined,
      update: async () => undefined,
      delete: async () => undefined,
    });

  // Writes the record as an earlier version did, with a positional groupId
  // and groupType and no group. Written to SQLite directly, as the store
  // client would validate it against the current schema.
  function writeLegacyRecord(
    runtime: ReturnType<typeof createRuntime>,
    id: string,
  ) {
    const storeId = runtime.state.storeId(id);
    const row = runtime.database
      .query(
        "SELECT state FROM stores WHERE store_name = $storeName AND store_id = $storeId",
      )
      .get({
        $storeName: durable.resourceStateStore.name,
        $storeId: storeId,
      }) as { state: string };
    const { group: _, ...record } = JSON.parse(row.state);
    runtime.database
      .query(
        "UPDATE stores SET state = $state WHERE store_name = $storeName AND store_id = $storeId",
      )
      .run({
        $state: JSON.stringify({ ...record, groupId: 0, groupType: "Legacy" }),
        $storeName: durable.resourceStateStore.name,
        $storeId: storeId,
      });
  }

  function groupedResource(name: string) {
    const legacy = new LegacyResource("legacy", { config: { name } });
    legacy.group = { type: "Legacy", id: "legacy-group", parents: [] };
    return legacy;
  }

  it("rewrites the record with the group when the resource is next updated", async () => {
    const resources: BaseResource[] = [groupedResource("before")];
    const runtime = createRuntime(resources, "legacy-group-update");

    await runtime.run("deploy-1");
    writeLegacyRecord(runtime, "legacy");
    expect(await runtime.state.get("legacy")).toMatchObject({
      groupId: 0,
      groupType: "Legacy",
    });

    resources[0] = groupedResource("after");
    await runtime.run("deploy-2");

    const node = await runtime.state.get("legacy");
    expect(node).toMatchObject({
      group: { type: "Legacy", id: "legacy-group", parents: [] },
      params: { name: "after" },
    });
    expect(node).not.toHaveProperty("groupId");
    expect(node).not.toHaveProperty("groupType");
    runtime.close();
  });

  it("destroys a resource whose record predates stable group IDs", async () => {
    const runtime = createRuntime(
      [groupedResource("before")],
      "legacy-group-destroy",
    );

    await runtime.run("deploy-1");
    writeLegacyRecord(runtime, "legacy");
    await runtime.destroy("destroy-1");

    expect(await runtime.state.values()).toHaveLength(0);
    runtime.close();
  });
});

describe("moving a resource between groups", () => {
  const create = vi.fn(async () => undefined);
  const update = vi.fn(async () => undefined);
  const remove = vi.fn(async () => undefined);
  const MovedResource = resource({
    type: "test/durable/moved",
    deletes: false,
    provider: "test",
  })
    // Cast: see LegacyResource.
    .defineSchema({
      name: { presence: "required", propertyType: "param", value: v.string() },
    } as any)
    .defineOperations({ create, update, delete: remove });

  function moved(group: ResourceGroupRef | null) {
    const instance = new MovedResource("moved", { config: { name: "same" } });
    instance.group = group;
    return instance;
  }

  it("rewrites the group in the record without replacing the resource", async () => {
    const resources: BaseResource[] = [moved(null)];
    const runtime = createRuntime(resources, "moved-group");

    await runtime.run("deploy-1");
    expect(await runtime.state.get("moved")).toMatchObject({ group: null });
    create.mockClear();

    const group = { type: "Moved", id: "moved-group", parents: [] };
    resources[0] = moved(group);
    await runtime.run("deploy-2");
    expect(await runtime.state.get("moved")).toMatchObject({
      group,
      lastOperation: "create",
    });

    resources[0] = moved(null);
    await runtime.run("deploy-3");
    expect(await runtime.state.get("moved")).toMatchObject({ group: null });

    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    runtime.close();
  });

  it("rewrites the record without calling the provider when the group's ancestry changes", async () => {
    const group = { type: "Moved", id: "moved-group", parents: [] };
    const resources: BaseResource[] = [moved(group)];
    const runtime = createRuntime(resources, "moved-ancestry");

    await runtime.run("deploy-1");
    create.mockClear();

    const nested = {
      ...group,
      parents: [
        { type: "Outer", id: "outer" },
        { type: "Middle", id: "middle" },
      ],
    };
    resources[0] = moved(nested);
    await runtime.run("deploy-2");
    const node = await runtime.state.get("moved");
    expect(node).toMatchObject({ lastOperation: "create" });
    expect(node?.group).toEqual(nested);

    // The same groups, with the parents in another order.
    const reordered = { ...group, parents: [...nested.parents].reverse() };
    resources[0] = moved(reordered);
    await runtime.run("deploy-3");
    expect((await runtime.state.get("moved"))?.group).toEqual(reordered);

    resources[0] = moved(group);
    await runtime.run("deploy-4");
    expect((await runtime.state.get("moved"))?.group).toEqual(group);

    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    runtime.close();
  });
});
