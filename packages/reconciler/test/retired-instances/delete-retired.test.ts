import { describe, expect, it } from "vitest";
import * as durable from "../../src/durable";
import { createPlan } from "../../src/planner";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime, readHolder } from "../helpers/deployment-runtime";
import {
  defineNamedWorld,
  declareBus,
  declareAll,
  retiredNames,
  type NamedWorld,
} from "../helpers/named-bus";

describe("create-first replacement", () => {
  it("deletes a retired resource at the end of the next deploy when a deploy stops after the create, and plans it as a delete", async () => {
    const world = defineNamedWorld();
    const resources = declareBus(world, "/");
    const runtime = createRuntime(resources, "cbd-stopped");

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareBus(world, "/new/"));
    world.control.failUpdate = () => new Error("update rejected");
    world.calls.length = 0;
    await expect(runtime.run("deploy-2")).rejects.toThrow("update rejected");
    expect(world.calls).toEqual(["create bus#2"]);
    expect(await retiredNames(runtime, world, "bus")).toEqual(["bus#1"]);

    const retired = (await runtime.state.get("bus"))!.retired![0]!;
    const plan = await createPlan({
      app: "app",
      stage: "test",
      resources,
      state: runtime.state,
      driftDetection: false,
    });
    expect(plan.nodes).toEqual([
      expect.objectContaining({ id: "bus", decision: "noop" }),
      expect.objectContaining({ id: "fn", decision: "update" }),
      {
        id: "bus",
        type: world.Bus.type,
        decision: "delete-retired",
        deletes: false,
        changes: [],
        retiredIndex: 0,
        retiredAt: retired.retiredAt,
        params: retired.params,
        dependsOn: [],
      },
    ]);

    // The function still uses the old bus, so deploy deletes the old bus
    // only after it has updated the function.
    await runtime.abandon("deploy-2");
    world.control.failUpdate = undefined;
    await runtime.run("deploy-3");
    expect(world.calls).toEqual([
      "create bus#2",
      "update fn#1",
      "delete bus#1",
    ]);
    expect(await runtime.state.get("bus")).not.toHaveProperty("retired");
    runtime.close();
  });

  it("keeps several retired instances of a resource, and deletes them oldest first", async () => {
    const world = defineNamedWorld();
    const resources = declareBus(world, "/");
    const runtime = createRuntime(resources, "cbd-several");

    await runtime.run("deploy-1");
    world.control.failUpdate = () => new Error("update rejected");
    resources.splice(0, resources.length, ...declareBus(world, "/2/"));
    await expect(runtime.run("deploy-2")).rejects.toThrow("update rejected");
    await runtime.abandon("deploy-2");
    resources.splice(0, resources.length, ...declareBus(world, "/3/"));
    await expect(runtime.run("deploy-3")).rejects.toThrow("update rejected");
    expect(await retiredNames(runtime, world, "bus")).toEqual([
      "bus#1",
      "bus#2",
    ]);

    await runtime.abandon("deploy-3");
    world.control.failUpdate = undefined;
    world.calls.length = 0;
    await runtime.run("deploy-4");
    expect(world.calls).toEqual([
      "update fn#1",
      "delete bus#1",
      "delete bus#2",
    ]);
    expect([...world.live.keys()].map(world.label)).toEqual(["fn#1", "bus#3"]);
    runtime.close();
  });

  it("deletes a dependent that is no longer in code before the retired resource that it uses", async () => {
    const world = defineNamedWorld();
    const resources = declareAll(world, "/");
    const runtime = createRuntime(resources, "cbd-orphan-dependent", {
      registry: createResourceRegistry([world.Rule, world.Permission]),
    });

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareBus(world, "/new/"));
    world.calls.length = 0;
    await runtime.run("deploy-2");

    expect(world.calls).toEqual([
      "create bus#2",
      "update fn#1",
      "delete permission",
      "delete rule#1",
      "delete bus#1",
    ]);
    runtime.close();
  });

  it("deletes the retired instances of an orphan just before the orphan", async () => {
    const world = defineNamedWorld();
    const resources = declareBus(world, "/");
    const runtime = createRuntime(resources, "cbd-orphan-retired", {
      registry: createResourceRegistry([world.Bus, world.Fn]),
    });

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareBus(world, "/new/"));
    world.control.failUpdate = () => new Error("update rejected");
    await expect(runtime.run("deploy-2")).rejects.toThrow("update rejected");

    await runtime.abandon("deploy-2");
    resources.splice(0, resources.length);
    world.calls.length = 0;
    await runtime.run("deploy-3");
    expect(world.calls).toEqual([
      "delete fn#1",
      "delete bus#1",
      "delete bus#2",
    ]);
    expect(await runtime.state.values()).toEqual([]);
    runtime.close();
  });

  it("fails when the provider refuses to delete a retired resource, names the dependents in code, and keeps the resource retired", async () => {
    const world = defineNamedWorld();
    const resources = declareBus(world, "/");
    const runtime = createRuntime(resources, "cbd-delete-refused");

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareBus(world, "/new/"));
    world.control.failDelete = (label) =>
      label === "bus#1" ? new Error("bus#1 is still in use") : undefined;
    await expect(runtime.run("deploy-2")).rejects.toThrow(
      "Cannot delete a retired instance of bus: bus#1 is still in use. These resources in code depend on bus, and deploy treats them as using its replacement: fn.",
    );
    expect(await retiredNames(runtime, world, "bus")).toEqual(["bus#1"]);

    await runtime.abandon("deploy-2");
    world.control.failDelete = undefined;
    world.calls.length = 0;
    await runtime.run("deploy-3");
    expect(world.calls).toEqual(["delete bus#1"]);
    expect(await runtime.state.get("bus")).not.toHaveProperty("retired");
    runtime.close();
  });

  /**
   * Deploys the bus three times, with the update of the function failing
   * after the first, so that the bus keeps two retired instances, bus#1 and
   * bus#2, and the function still uses bus#1.
   */
  async function keepTwoRetired(world: NamedWorld, executionId: string) {
    const resources = declareBus(world, "/");
    const runtime = createRuntime(resources, executionId);
    await runtime.run("deploy-1");
    world.control.failUpdate = () => new Error("update rejected");
    for (const [index, path] of ["/2/", "/3/"].entries()) {
      resources.splice(0, resources.length, ...declareBus(world, path));
      await expect(runtime.run(`deploy-${index + 2}`)).rejects.toThrow(
        "update rejected",
      );
      await runtime.abandon(`deploy-${index + 2}`);
    }
    world.control.failUpdate = undefined;
    expect(await retiredNames(runtime, world, "bus")).toEqual([
      "bus#1",
      "bus#2",
    ]);
    world.calls.length = 0;
    return runtime;
  }

  it("deletes a later retired instance after the provider refuses to delete an earlier one, and keeps the refused one retired", async () => {
    const world = defineNamedWorld();
    const runtime = await keepTwoRetired(world, "cbd-refused-first");

    world.control.failDelete = (label) =>
      label === "bus#1" ? new Error("bus#1 is still in use") : undefined;
    await expect(runtime.run("deploy-4")).rejects.toThrow(
      "Cannot delete a retired instance of bus: bus#1 is still in use.",
    );
    // A refused delete makes no call.
    expect(world.calls).toEqual(["update fn#1", "delete bus#2"]);
    expect(await retiredNames(runtime, world, "bus")).toEqual(["bus#1"]);

    await runtime.abandon("deploy-4");
    world.control.failDelete = undefined;
    await runtime.run("deploy-5");
    expect(await runtime.state.get("bus")).not.toHaveProperty("retired");
    runtime.close();
  });

  it("names every retired instance that the provider refuses to delete", async () => {
    const world = defineNamedWorld();
    const runtime = await keepTwoRetired(world, "cbd-refused-both");

    world.control.failDelete = (label) =>
      label === "bus#1" || label === "bus#2"
        ? new Error(`${label} is still in use`)
        : undefined;
    await expect(runtime.run("deploy-4")).rejects.toThrow(
      "Cannot delete 2 retired instances of bus: bus#1 is still in use; bus#2 is still in use. These resources in code depend on bus, and deploy treats them as using its replacement: fn. If one of them still uses a retired instance, change it so that deploy updates it. The instances stay retired, and the next deploy tries to delete them again.",
    );
    expect(await retiredNames(runtime, world, "bus")).toEqual([
      "bus#1",
      "bus#2",
    ]);
    runtime.close();
  });

  it("deletes a later retired instance in destroy after the provider refuses to delete an earlier one, and then the current one", async () => {
    const world = defineNamedWorld();
    const runtime = await keepTwoRetired(world, "cbd-destroy-refused-first");

    world.control.failDelete = (label) =>
      label === "bus#1" ? new Error("bus#1 is still in use") : undefined;
    await expect(runtime.destroy("destroy-1")).rejects.toThrow(
      "Cannot delete a retired instance of bus: bus#1 is still in use. Destroy deleted the current instance, and the record keeps the retired instance as its current one. The next destroy tries to delete it again.",
    );
    expect(world.calls).toEqual([
      "delete fn#1",
      "delete bus#2",
      "delete bus#3",
    ]);
    const record = await runtime.state.get("bus");
    expect(world.label(record!.params.name as string)).toBe("bus#1");
    expect(await retiredNames(runtime, world, "bus")).toEqual([]);

    await runtime.abandon("destroy-1");
    world.control.failDelete = undefined;
    await runtime.destroy("destroy-2");
    expect(await runtime.state.values()).toEqual([]);
    runtime.close();
  });

  it("fails with the version conflict when another writer moves the record during the delete of a retired resource", async () => {
    const world = defineNamedWorld();
    const resources = declareBus(world, "/");
    const runtime = createRuntime(resources, "cbd-retired-race");

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareBus(world, "/new/"));
    world.control.beforeDelete = async (label) => {
      if (label !== "bus#1") return;
      await runtime.storeClient.updateStore({
        definition: durable.resourceStateStore,
        id: runtime.state.storeId("bus"),
        updater: (draft: any) => {
          draft.lastOperationAt = "1999-01-01T00:00:00.000Z";
        },
      });
    };
    await expect(runtime.run("deploy-2")).rejects.toMatchObject({
      name: "VersionConflict",
    });
    expect(await retiredNames(runtime, world, "bus")).toEqual(["bus#1"]);
    runtime.close();
  });

  it("resumes the delete of a retired resource after a crash that follows the remote delete", async () => {
    const world = defineNamedWorld();
    const resources = declareBus(world, "/");
    const runtime = createRuntime(resources, "cbd-resume-retired", {
      crashAfterStep: "notation:retired:bus:retired:0:delete:remote:attempt:0",
    });

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareBus(world, "/new/"));
    world.calls.length = 0;
    await expect(runtime.run("deploy-2")).rejects.toThrow(
      "simulated process crash",
    );
    expect(await retiredNames(runtime, world, "bus")).toEqual(["bus#1"]);
    // The crash ends the delivery, not the execution, so the hold is kept.
    expect(await readHolder(runtime, "cbd-resume-retired")).toBe("deploy-2");

    await runtime.run("deploy-2");
    expect(world.calls).toEqual([
      "create bus#2",
      "update fn#1",
      "delete bus#1",
    ]);
    expect(await runtime.state.get("bus")).not.toHaveProperty("retired");
    runtime.close();
  });

  it("deletes a record's retired instances just before the record in destroy, after the dependents in code", async () => {
    const world = defineNamedWorld();
    const resources = declareBus(world, "/");
    const runtime = createRuntime(resources, "cbd-destroy");

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareBus(world, "/new/"));
    world.control.failUpdate = () => new Error("update rejected");
    await expect(runtime.run("deploy-2")).rejects.toThrow("update rejected");

    // The function still uses the old bus.
    await runtime.abandon("deploy-2");
    world.calls.length = 0;
    await runtime.destroy("destroy-1");
    expect(world.calls).toEqual([
      "delete fn#1",
      "delete bus#1",
      "delete bus#2",
    ]);
    expect(await runtime.state.values()).toEqual([]);
    runtime.close();
  });

  it("deletes a record and its retired instances in destroy before a resource that a retired instance depends on and the record's resource does not", async () => {
    const world = defineNamedWorld();
    // In code, the rule comes before the function, so destroy deletes the
    // function first. The old rule is on the function, and the new rule is
    // on the bus.
    const declare = (onFn: boolean) => {
      const bus = new world.Bus("bus", { config: { path: "/" } as any });
      const fn = new world.Fn("fn", {
        config: {} as any,
        dependencies: { parent: bus },
      });
      const rule = new world.Rule("rule", {
        config: { path: onFn ? "/" : "/new/" } as any,
        dependencies: { parent: onFn ? fn : bus },
      });
      return [bus, rule, fn];
    };
    const resources = declare(true);
    const runtime = createRuntime(resources, "cbd-destroy-retired-edge");

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declare(false));
    world.control.failDelete = (label) =>
      label === "rule#1" ? new Error("rule#1 is busy") : undefined;
    await expect(runtime.run("deploy-2")).rejects.toThrow("rule#1 is busy");
    expect(await retiredNames(runtime, world, "rule")).toEqual(["rule#1"]);

    await runtime.abandon("deploy-2");
    world.control.failDelete = undefined;
    world.calls.length = 0;
    await runtime.destroy("destroy-1");
    expect(world.calls).toEqual([
      "delete rule#1",
      "delete rule#2",
      "delete fn#1",
      "delete bus#1",
    ]);
    expect(await runtime.state.values()).toEqual([]);
    runtime.close();
  });

  it("deletes a dependent that a stopped deploy did not reach in destroy before the retired instance that it uses, also when destroy reaches what that instance depends on first", async () => {
    const world = defineNamedWorld();
    // The old rule is on b, and the new rule is on the bus. d is on the rule.
    // In the second deploy, b comes after d in deploy order, so destroy
    // reaches b before d.
    const declare = (onB: boolean) => {
      const bus = new world.Bus("bus", { config: { path: "/" } as any });
      const x = new world.Fn("x", {
        config: {} as any,
        dependencies: { parent: bus },
      });
      const b = new world.Fn("b", {
        config: {} as any,
        dependencies: { parent: x },
      });
      const rule = new world.Rule("rule", {
        config: { path: onB ? "/" : "/new/" } as any,
        dependencies: { parent: onB ? b : bus },
      });
      const d = new world.Fn("d", {
        config: {} as any,
        dependencies: { parent: rule },
      });
      return onB ? [bus, x, b, rule, d] : [bus, x, rule, d, b];
    };
    const resources = declare(true);
    const runtime = createRuntime(resources, "cbd-destroy-unreached");

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declare(false));
    world.control.failUpdate = () => new Error("update rejected");
    await expect(runtime.run("deploy-2")).rejects.toThrow("update rejected");
    expect(await retiredNames(runtime, world, "rule")).toEqual(["rule#1"]);

    await runtime.abandon("deploy-2");
    world.control.failUpdate = undefined;
    world.calls.length = 0;
    await runtime.destroy("destroy-1");
    expect(world.calls).toEqual([
      "delete d#1",
      "delete rule#1",
      "delete rule#2",
      "delete b#1",
      "delete x#1",
      "delete bus#1",
    ]);
    expect(await runtime.state.values()).toEqual([]);
    runtime.close();
  });

  it("fails destroy when the provider refuses to delete a retired resource, deletes the current one, and keeps the retired one as the record", async () => {
    const world = defineNamedWorld();
    const resources = declareBus(world, "/");
    const runtime = createRuntime(resources, "cbd-destroy-refused");

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareBus(world, "/new/"));
    world.control.failDelete = (label) =>
      label === "bus#1" ? new Error("bus#1 is still in use") : undefined;
    await expect(runtime.run("deploy-2")).rejects.toThrow(
      "bus#1 is still in use",
    );

    await runtime.abandon("deploy-2");
    await expect(runtime.destroy("destroy-1")).rejects.toThrow(
      "Cannot delete a retired instance of bus: bus#1 is still in use. Destroy deleted the current instance, and the record keeps the retired instance as its current one. The next destroy tries to delete it again.",
    );
    const record = await runtime.state.get("bus");
    expect(world.label(record!.params.name as string)).toBe("bus#1");
    expect(await retiredNames(runtime, world, "bus")).toEqual([]);
    expect(world.calls).toContain("delete bus#2");
    runtime.close();
  });

  it("fails destroy with both errors when the provider refuses to delete a retired resource and then fails to delete the current one", async () => {
    const world = defineNamedWorld();
    const resources = declareBus(world, "/");
    const runtime = createRuntime(resources, "cbd-destroy-refused-both");

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareBus(world, "/new/"));
    world.control.failDelete = (label) =>
      label === "bus#1" ? new Error("bus#1 is still in use") : undefined;
    await expect(runtime.run("deploy-2")).rejects.toThrow(
      "bus#1 is still in use",
    );

    await runtime.abandon("deploy-2");
    world.control.failDelete = (label) =>
      label === "bus#1"
        ? new Error("bus#1 is still in use")
        : label === "bus#2"
          ? new Error("bus#2 delete rejected")
          : undefined;
    await expect(runtime.destroy("destroy-1")).rejects.toThrow(
      "Cannot delete a retired instance of bus: bus#1 is still in use. Destroy then failed to delete the current instance: bus#2 delete rejected. The record stays in state with its instances that are left, and the next destroy tries to delete them again.",
    );
    const record = await runtime.state.get("bus");
    expect(world.label(record!.params.name as string)).toBe("bus#2");
    expect(await retiredNames(runtime, world, "bus")).toEqual(["bus#1"]);
    runtime.close();
  });

  it("deletes the retired instances of a class that has lost its physicalName param before a delete-first replace of the resource", async () => {
    const world = defineNamedWorld();
    const resources = declareBus(world, "/");
    const runtime = createRuntime(resources, "cbd-lost-physical-name");

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareBus(world, "/2/"));
    world.control.failUpdate = () => new Error("update rejected");
    await expect(runtime.run("deploy-2")).rejects.toThrow("update rejected");
    expect(await retiredNames(runtime, world, "bus")).toEqual(["bus#1"]);

    await runtime.abandon("deploy-2");
    world.control.failUpdate = undefined;
    const bus = new world.PlainBus("bus", {
      config: { name: "plain-bus", path: "/3/" } as any,
    });
    const fn = new world.Fn("fn", {
      config: {} as any,
      dependencies: { parent: bus },
    });
    resources.splice(0, resources.length, bus, fn);
    world.calls.length = 0;
    await runtime.run("deploy-3");

    expect(world.calls).toEqual([
      "delete bus#1",
      "delete bus#2",
      "create plain-bus",
      "update fn#1",
    ]);
    expect(await runtime.state.get("bus")).not.toHaveProperty("retired");
    runtime.close();
  });

  it("deletes a dependent that blocks a delete-first replace through the edge of its retired instance, with its retired instances", async () => {
    const world = defineNamedWorld();
    // The old rule is on the bus, and the new rule is on the function.
    const declare = (busPath: string, onBus: boolean) => {
      const bus = new world.PlainBus("bus", {
        config: { name: "plain-bus", path: busPath } as any,
      });
      const fn = new world.Fn("fn", {
        config: {} as any,
        dependencies: { parent: bus },
      });
      const rule = new world.Rule("rule", {
        config: {} as any,
        dependencies: { parent: onBus ? bus : fn },
      });
      return [bus, fn, rule];
    };
    const resources = declare("/", true);
    const runtime = createRuntime(resources, "cbd-cascade-retired-edge");

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declare("/", false));
    world.control.failDelete = (label) =>
      label === "rule#1" ? new Error("rule#1 is busy") : undefined;
    await expect(runtime.run("deploy-2")).rejects.toThrow("rule#1 is busy");
    expect(await retiredNames(runtime, world, "rule")).toEqual(["rule#1"]);

    await runtime.abandon("deploy-2");
    world.control.failDelete = undefined;
    resources.splice(0, resources.length, ...declare("/new/", false));
    world.calls.length = 0;
    await runtime.run("deploy-3");

    // Without the cascade, the provider refuses the delete of the bus, as
    // the old rule names it as its parent.
    expect(world.calls).toEqual([
      "delete rule#1",
      "delete rule#2",
      "delete plain-bus",
      "create plain-bus",
      "create rule#3",
    ]);
    expect(await runtime.state.get("rule")).not.toHaveProperty("retired");
    runtime.close();
  });

  it("keeps the retired instances of a record in code that an orphan with no class depends on", async () => {
    const world = defineNamedWorld();
    const resources = declareAll(world, "/");
    const runtime = createRuntime(resources, "cbd-kept-by-unregistered", {
      registry: createResourceRegistry([]),
    });

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareBus(world, "/new/"));
    world.calls.length = 0;
    await runtime.run("deploy-2");

    // The rule and the permission have no class. The rule depends on the
    // bus, so the sweep keeps the old bus, which the rule still uses.
    expect(world.calls).toEqual(["create bus#2", "update fn#1"]);
    expect(await retiredNames(runtime, world, "bus")).toEqual(["bus#1"]);
    runtime.close();
  });
});
