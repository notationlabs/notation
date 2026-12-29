import { resource, ResourceNotFoundError } from "@notation/resource";
import { ApprovalRequiredError, reviewChanges } from "../../src/approval";
import { createResourceRegistry } from "../../src/resource-registry";
import * as v from "valibot";
import { expect, it } from "vitest";
import { createRuntime } from "../helpers/in-memory-runtime";

// A Worker gets its Durable Object data from an update. If the update is
// interrupted, the provider can have the data while state doesn't know it.
function createWorld() {
  const live = new Map<string, string[]>();
  const during: { update?: () => Promise<void> } = {};
  const Script = resource<any>({
    type: "test/workers/Script",
    provider: "test",
    deletes: ({ objects }: any) => (objects?.length ? "object data" : false),
  })
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        immutable: true,
        value: v.string(),
      },
      objects: {
        propertyType: "param",
        presence: "required",
        value: v.array(v.string()),
      },
    } as any)
    .defineOperations({
      create: async ({ name, objects }: any) => {
        live.set(name, objects);
      },
      read: async ({ name }: any) => {
        if (!live.has(name)) throw new ResourceNotFoundError(name);
        return { name, objects: live.get(name)! };
      },
      update: async ({ name }: any, _patch: any, { objects }: any) => {
        live.set(name, objects);
        await during.update?.();
      },
      delete: async ({ name }: any) => {
        live.delete(name);
      },
    } as any) as any;
  return {
    live,
    during,
    registry: createResourceRegistry([Script]),
    declare: (objects: string[]) => [
      new Script("api", { config: { name: "api", objects } }),
    ],
  };
}

it("asks before it deletes data that an interrupted update may have added", async () => {
  const world = createWorld();
  const options = { registry: world.registry, approval: undefined as any };
  const runtime = createRuntime(options);
  const review = (workflow: "deploy" | "destroy") =>
    reviewChanges(workflow, {
      resources: [],
      state: runtime.state,
      app: "shop",
      stage: "prod",
      deploymentId: runtime.state.deploymentId,
      registry: world.registry,
    });

  await runtime.deploy("first", world.declare([]));
  expect((await review("deploy")).plan.nodes[0]!.deletes).toBe(false);

  world.during.update = async () => {
    delete world.during.update;
    await runtime.leaseOf("second").release();
  };
  await expect(
    runtime.deploy("second", world.declare(["Room"])),
  ).rejects.toThrow("no longer holds");
  expect(world.live.get("api")).toEqual(["Room"]);
  expect((await runtime.state.values())[0]!.params.objects).toEqual([]);

  const reviewed = await review("deploy");
  expect(reviewed.plan.nodes[0]!.deletes).toBe("object data");
  expect((await review("destroy")).plan.nodes[0]!.deletes).toBe("object data");
  await expect(runtime.deploy("third", [])).rejects.toSatisfy(
    ApprovalRequiredError.is,
  );
  expect(world.live.has("api")).toBe(true);

  options.approval = reviewed.approval;
  await runtime.deploy("fourth", []);
  expect(world.live.has("api")).toBe(false);
});
