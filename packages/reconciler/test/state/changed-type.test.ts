import {
  resource,
  type BaseResource,
  type ResourceType,
} from "../helpers/resources";
import { describe, expect, it } from "vitest";
import type { ReconcilerEvent } from "../../src/events";
import { createResourceRegistry } from "../../src/resource-registry";
import { ResourceTypeChangedError } from "../../src/resource-type";
import { createRuntime } from "../helpers/deployment-runtime";

describe("a resource whose state record has another type", () => {
  function defineTyped(type: string, calls: string[]) {
    return resource({
      type: type as ResourceType,
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => void calls.push(`create ${type}`),
        delete: async () => void calls.push(`delete ${type}`),
      });
  }

  it("fails deploy before any change", async () => {
    const calls: string[] = [];
    const Old = defineTyped("test/durable/old", calls);
    const New = defineTyped("test/durable/new", calls);
    const resources: BaseResource[] = [new Old("permission")];
    const runtime = createRuntime(resources, "type-changed-deploy", {
      registry: createResourceRegistry([Old]),
    });
    await runtime.run("deploy-1");

    resources[0] = new New("permission");
    const deploy = runtime.run("deploy-2");

    await expect(deploy).rejects.toSatisfy(ResourceTypeChangedError.is);
    await expect(deploy).rejects.toThrow(
      "Resource permission has type test/durable/new in the graph, but its state record has type test/durable/old",
    );
    expect(calls).toEqual(["create test/durable/old"]);
    expect(await runtime.state.get("permission")).toMatchObject({
      type: "test/durable/old",
    });
    runtime.close();
  });

  it("destroys the record through the class of its type, in dependency order", async () => {
    const calls: string[] = [];
    const Old = defineTyped("test/durable/old", calls);
    const New = defineTyped("test/durable/new", calls);
    const Role = defineTyped("test/durable/role", calls);
    const Fn = defineTyped("test/durable/fn", calls);
    const role = new Role("role");
    const resources: BaseResource[] = [
      role,
      new Old("permission", { dependencies: { role } }),
    ];
    const runtime = createRuntime(resources, "type-changed-destroy", {
      registry: createResourceRegistry([Old]),
    });
    await runtime.run("deploy-1");

    const permission = new New("permission", { dependencies: { role } });
    resources.splice(
      1,
      1,
      permission,
      new Fn("fn", { dependencies: { permission } }),
    );
    calls.length = 0;
    await runtime.destroy("destroy-1");

    expect(calls).toEqual([
      "delete test/durable/old",
      "delete test/durable/role",
    ]);
    expect(await runtime.state.values()).toEqual([]);
    runtime.close();
  });

  it("keeps the record and its dependencies in destroy when the class of its type is not registered", async () => {
    const calls: string[] = [];
    const events: ReconcilerEvent[] = [];
    const Old = defineTyped("test/durable/old", calls);
    const New = defineTyped("test/durable/new", calls);
    const Role = defineTyped("test/durable/role", calls);
    const Other = defineTyped("test/durable/other", calls);
    const role = new Role("role");
    const resources: BaseResource[] = [
      role,
      new Old("permission", { dependencies: { role } }),
      new Other("other"),
    ];
    const runtime = createRuntime(resources, "type-changed-unregistered", {
      registry: createResourceRegistry([]),
      emit: (event) => void events.push(event),
    });
    await runtime.run("deploy-1");

    resources[1] = new New("permission", { dependencies: { role } });
    calls.length = 0;
    await runtime.destroy("destroy-1");

    expect(calls).toEqual(["delete test/durable/other"]);
    expect(
      events.filter(
        (event) => event.event === "reconciler.orphan-deletion.skipped",
      ),
    ).toEqual([
      expect.objectContaining({
        workflow: "destroy",
        resourceId: "permission",
        resourceType: "test/durable/old",
        keptDependencies: ["role"],
      }),
    ]);
    expect(
      (await runtime.state.values()).map((node) => node.id).sort(),
    ).toEqual(["permission", "role"]);
    runtime.close();
  });
});
