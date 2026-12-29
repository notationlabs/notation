import * as v from "valibot";
import {
  resource,
  type BaseResource,
  type ResourceType,
} from "../helpers/resources";
import { describe, expect, it, vi } from "vitest";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/deployment-runtime";

describe("dependency ordering", () => {
  it("destroys dependents before their dependencies", async () => {
    const order: string[] = [];
    const Dependency = resource({
      type: "test/durable/dependency",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        delete: async () => void order.push("dependency"),
      });
    const Dependent = resource({
      type: "test/durable/dependent",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        delete: async () => void order.push("dependent"),
      });
    const dependency = new Dependency("dependency");
    const dependent = new Dependent("dependent", {
      dependencies: { dependency },
    });
    const runtime = createRuntime([dependency, dependent], "destroy-order");

    await runtime.run("deploy-before-ordered-destroy");
    await runtime.destroy("ordered-destroy");

    expect(order).toEqual(["dependent", "dependency"]);
    runtime.close();
  });
});

describe("orphan deletion", () => {
  it("deletes orphaned resources through the registry on a later deployment", async () => {
    const deleteSpy = vi.fn(async () => undefined);
    const OrphanResource = resource({
      type: "test/durable/orphan",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({ create: async () => undefined, delete: deleteSpy });
    const resources: BaseResource[] = [new OrphanResource("orphan")];
    const runtime = createRuntime(resources, "orphan-deletion", {
      registry: createResourceRegistry([OrphanResource]),
    });

    await runtime.run("deploy-1");
    expect(await runtime.state.values()).toHaveLength(1);

    resources.length = 0;
    await runtime.run("deploy-2");

    expect(deleteSpy).toHaveBeenCalledOnce();
    expect(await runtime.state.values()).toHaveLength(0);
    expect(await runtime.state.get("orphan")).toBeUndefined();
    runtime.close();
  });

  it("deletes orphans through the registry and the classes of the graph together", async () => {
    const deleted: string[] = [];
    const define = (type: string) =>
      resource({ type: type as ResourceType, deletes: false, provider: "test" })
        .defineSchema({})
        .defineOperations({
          create: async () => undefined,
          delete: async () => void deleted.push(type),
        });
    const InGraph = define("test/durable/in-graph");
    const Registered = define("test/durable/registered");
    const resources: BaseResource[] = [
      new InGraph("kept"),
      new InGraph("in-graph-orphan"),
      new Registered("registered-orphan"),
    ];
    const runtime = createRuntime(resources, "orphan-merged-registry", {
      registry: createResourceRegistry([Registered]),
    });
    await runtime.run("deploy-1");

    resources.splice(1);
    await runtime.run("deploy-2");

    expect(deleted.sort()).toEqual([
      "test/durable/in-graph",
      "test/durable/registered",
    ]);
    expect((await runtime.state.values()).map((node) => node.id)).toEqual([
      "kept",
    ]);
    runtime.close();
  });
});

describe("the cleanup graph", () => {
  /**
   * Resources whose delete fails while their name is in `failing`. `deleted`
   * lists the names that were deleted, in order.
   */
  function defineNodes(type = "test/durable/cleanup-node") {
    const deleted: string[] = [];
    const failing = new Set<string>();
    const Node = resource({
      type: type as ResourceType,
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          primaryKey: true,
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async () => undefined,
        delete: async (key: any) => {
          if (failing.has(key.name)) throw new Error(`${key.name} refused`);
          deleted.push(key.name);
        },
      });
    const node = (
      id: string,
      dependencies: Record<string, BaseResource> = {},
    ) => new Node(id, { config: { name: id } as any, dependencies });
    return { Node, node, deleted, failing };
  }

  it("goes on after a failed delete in destroy, and keeps only what the failed resource depends on", async () => {
    const { node, deleted, failing } = defineNodes();
    const base = node("base");
    const resources = [
      base,
      node("broken", { base }),
      node("sibling", { base }),
      node("lone"),
    ];
    const runtime = createRuntime(resources, "cleanup-destroy-failure");
    await runtime.run("deploy");

    failing.add("broken");
    const error = await runtime.destroy("destroy-1").catch((error) => error);

    expect(error).toMatchObject({
      name: "ResourcesFailedError",
      failed: [{ resourceId: "broken", message: "broken refused" }],
      blocked: [{ resourceId: "base", after: ["broken"] }],
    });
    expect(error.message).toBe(
      [
        "The destroy failed.",
        "These resources failed:",
        "  broken: broken refused",
        "These resources were left as they are, because a resource that depends on them was not deleted:",
        "  base (after broken)",
      ].join("\n"),
    );
    expect([...deleted].sort()).toEqual(["lone", "sibling"]);
    expect((await runtime.state.values()).map((n) => n.id).sort()).toEqual([
      "base",
      "broken",
    ]);

    failing.clear();
    await runtime.destroy("destroy-2");
    expect(deleted.slice(2)).toEqual(["broken", "base"]);
    expect(await runtime.state.values()).toHaveLength(0);
    runtime.close();
  });

  it("throws the error of the only failed delete as it is", async () => {
    const { node, failing } = defineNodes();
    const runtime = createRuntime(
      [node("broken"), node("lone")],
      "cleanup-destroy-single",
    );
    await runtime.run("deploy");

    failing.add("broken");
    await expect(runtime.destroy("destroy")).rejects.toThrow(
      /^broken refused$/,
    );
    runtime.close();
  });

  it("goes on after a failed orphan delete in deploy, and keeps only what the failed orphan depends on", async () => {
    const { Node, node, deleted, failing } = defineNodes();
    const base = node("base");
    const resources: BaseResource[] = [
      base,
      node("broken", { base }),
      node("lone"),
    ];
    const runtime = createRuntime(resources, "cleanup-deploy-failure", {
      registry: createResourceRegistry([Node]),
    });
    await runtime.run("deploy-1");

    resources.length = 0;
    failing.add("broken");
    const error = await runtime.run("deploy-2").catch((error) => error);

    expect(error).toMatchObject({
      name: "ResourcesFailedError",
      failed: [{ resourceId: "broken" }],
      blocked: [{ resourceId: "base", after: ["broken"] }],
    });
    expect(deleted).toEqual(["lone"]);

    failing.clear();
    await runtime.run("deploy-3");
    expect(deleted).toEqual(["lone", "broken", "base"]);
    expect(await runtime.state.values()).toHaveLength(0);
    runtime.close();
  });

  it("does not run the cleanup after a failed apply", async () => {
    const { Node, node, deleted } = defineNodes();
    const Failing = resource({
      type: "test/durable/cleanup-failing-create",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => {
          throw new Error("create refused");
        },
        delete: async () => undefined,
      });
    const resources: BaseResource[] = [node("orphan")];
    const runtime = createRuntime(resources, "cleanup-after-failed-apply", {
      registry: createResourceRegistry([Node]),
    });
    await runtime.run("deploy-1");

    resources.splice(0, 1, new Failing("new"));
    await expect(runtime.run("deploy-2")).rejects.toThrow("create refused");

    expect(deleted).toEqual([]);
    expect(await runtime.state.get("orphan")).toBeDefined();
    runtime.close();
  });

  it("replays the deletes that finished when a delivery crashes in the middle of the graph", async () => {
    const { node, deleted } = defineNodes();
    const base = node("base");
    const runtime = createRuntime(
      [base, node("first", { base }), node("second", { base })],
      "cleanup-crash",
      {
        crashAfterStep: "notation:destroy:second:delete:remote:attempt:0",
      },
    );
    await runtime.run("deploy");

    await expect(runtime.destroy("destroy")).rejects.toThrow(
      "simulated process crash",
    );
    expect(deleted).toContain("second");
    expect(deleted).not.toContain("base");

    // Both dependents finish in this delivery, one of them from its record,
    // and only then does the delete of base start.
    await runtime.destroy("destroy");
    expect([...deleted].sort()).toEqual(["base", "first", "second"]);
    expect(deleted.at(-1)).toBe("base");
    expect(await runtime.state.values()).toHaveLength(0);
    runtime.close();
  });
});
