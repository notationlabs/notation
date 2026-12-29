import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  type ResourceDeletion,
  type BaseResource,
} from "../helpers/resources";
import { describe, expect, it } from "vitest";
import type { ReconcilerEvent } from "../../src/events";
import { createRuntime } from "../helpers/deployment-runtime";
import {
  defineNamedWorld,
  declareBus,
  declareAll,
  replaceDecisions,
  retiredNames,
} from "../helpers/named-bus";

describe("create-first replacement", () => {
  it("creates the replacement first, moves the dependents to it, and deletes the replaced resources at the end", async () => {
    const world = defineNamedWorld();
    const resources = declareAll(world, "/");
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(resources, "cbd-replace", {
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    const before = await runtime.state.snapshot("bus");
    resources.splice(0, resources.length, ...declareAll(world, "/new/"));
    world.calls.length = 0;
    await runtime.run("deploy-2");

    // The rule has a generated name, so it is replaced create-first too. The
    // permission's name comes from config, so it is replaced delete-first.
    // The old rule is deleted before the old bus, which it uses.
    expect(world.calls).toEqual([
      "create bus#2",
      "update fn#1",
      "create rule#2",
      "delete permission",
      "create permission",
      "delete rule#1",
      "delete bus#1",
    ]);
    expect(replaceDecisions(events)).toEqual({
      bus: "create-first",
      rule: "create-first",
      permission: "delete-first",
    });
    // No dependent was deleted before the bus because it blocks the delete.
    expect(
      events.filter(
        (event) =>
          event.event === "reconciler.operation.lifecycle" &&
          event.reason === "dependency-replaced",
      ),
    ).toEqual([]);
    expect(
      events
        .filter(
          (event) =>
            event.event === "reconciler.operation.lifecycle" &&
            event.operation === "delete" &&
            event.status === "success" &&
            event.reason === "retired",
        )
        .map((event: any) => event.resourceId),
    ).toEqual(["rule", "bus"]);
    const after = await runtime.state.snapshot("bus");
    expect(after.instanceId).toBe(before.instanceId);
    expect(after.state).not.toHaveProperty("retired");
    expect(after.state!.params).toMatchObject({ path: "/new/" });
    expect(await runtime.state.get("rule")).not.toHaveProperty("retired");
    runtime.close();
  });

  it("retires the replaced resource in the write of the replacement's creating record", async () => {
    const world = defineNamedWorld();
    const resources = declareBus(world, "/");
    const runtime = createRuntime(resources, "cbd-creating");

    await runtime.run("deploy-1");
    const before = (await runtime.state.get("bus"))!;
    resources.splice(0, resources.length, ...declareBus(world, "/new/"));
    let creating: Awaited<ReturnType<typeof runtime.state.get>>;
    world.control.beforeCreate = async () => {
      creating = await runtime.state.get("bus");
    };
    await runtime.run("deploy-2");

    expect(creating!).toMatchObject({
      version: before.version + 1,
      lastOperation: "creating",
      params: { path: "/new/" },
      retired: [
        {
          config: before.config,
          params: before.params,
          output: before.output,
          dependsOn: [],
          retiredAt: expect.any(String),
        },
      ],
    });
    expect(creating!.params.name).not.toBe(before.params.name);
    expect(await runtime.state.get("bus")).not.toHaveProperty("retired");
    runtime.close();
  });

  it("writes back the record of the replaced resource when the create fails, and deletes nothing", async () => {
    const world = defineNamedWorld();
    const resources = declareBus(world, "/");
    const runtime = createRuntime(resources, "cbd-create-fails");

    await runtime.run("deploy-1");
    const before = await runtime.state.get("bus");
    resources.splice(0, resources.length, ...declareBus(world, "/new/"));
    world.control.failCreate = (params) =>
      params.path === "/new/" ? new Error("create rejected") : undefined;
    world.calls.length = 0;
    await expect(runtime.run("deploy-2")).rejects.toThrow("create rejected");

    expect(world.calls).toEqual([]);
    expect([...world.live.keys()].map(world.label)).toEqual(["bus#1", "fn#1"]);
    const { version: _, ...restored } = before!;
    expect(await runtime.state.get("bus")).toEqual({
      ...restored,
      version: before!.version + 2,
      lastOperationAt: expect.any(String),
    });

    await runtime.abandon("deploy-2");
    world.control.failCreate = undefined;
    await runtime.run("deploy-3");
    expect(world.calls).toEqual([
      "create bus#2",
      "update fn#1",
      "delete bus#1",
    ]);
    runtime.close();
  });

  it("writes back the retired instances that the record listed when the create of a second replacement fails", async () => {
    const world = defineNamedWorld();
    const resources = declareBus(world, "/");
    const runtime = createRuntime(resources, "cbd-create-fails-retired");

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareBus(world, "/2/"));
    world.control.failUpdate = () => new Error("update rejected");
    await expect(runtime.run("deploy-2")).rejects.toThrow("update rejected");
    expect(await retiredNames(runtime, world, "bus")).toEqual(["bus#1"]);

    await runtime.abandon("deploy-2");
    resources.splice(0, resources.length, ...declareBus(world, "/3/"));
    world.control.failCreate = () => new Error("create rejected");
    await expect(runtime.run("deploy-3")).rejects.toThrow("create rejected");
    expect(await retiredNames(runtime, world, "bus")).toEqual(["bus#1"]);
    expect(await runtime.state.get("bus")).toMatchObject({
      lastOperation: "create",
      params: { path: "/2/" },
    });
    runtime.close();
  });

  it("keeps the replaced resource retired when the create has an unknown outcome, and deletes it once the next deploy resolves the create", async () => {
    const world = defineNamedWorld();
    const resources = declareBus(world, "/");
    const runtime = createRuntime(resources, "cbd-unknown", {
      maxOperationAttempts: 2,
    });

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareBus(world, "/new/"));
    // The create makes the bus, but its outcome is unknown, and the lookup
    // can't read it.
    world.control.failCreate = (params) => {
      if (params.path !== "/new/") return undefined;
      world.live.set(params.name, { ...params, blocks: false });
      return new ResourceCreationUnknownError("socket timed out");
    };
    world.control.failRead = () => new Error("access denied");
    world.calls.length = 0;
    await expect(runtime.run("deploy-2")).resolves.toMatchObject({
      status: "suspended",
    });
    runtime.advance(1_000);
    // The bus fails, and the function, which needs it, is left as it is.
    await expect(runtime.run("deploy-2")).rejects.toMatchObject({
      name: "ResourcesFailedError",
      failed: [
        {
          resourceId: "bus",
          message: expect.stringContaining("is still unknown after 2 attempts"),
        },
      ],
      blocked: [{ resourceId: "fn", after: ["bus"] }],
    });
    expect(await runtime.state.get("bus")).toMatchObject({
      lastOperation: "creating",
    });
    expect(await retiredNames(runtime, world, "bus")).toEqual(["bus#1"]);

    await runtime.abandon("deploy-2");
    world.control.failCreate = undefined;
    world.control.failRead = undefined;
    await runtime.run("deploy-3");
    // Deploy takes over the bus that the create made.
    expect(world.calls).toEqual(["update fn#1", "delete bus#1"]);
    expect([...world.live.values()].map((item) => item.path)).toEqual([
      undefined,
      "/new/",
    ]);
    expect(await runtime.state.get("bus")).not.toHaveProperty("retired");
    runtime.close();
  });

  it("in a dry run, reports both halves and changes nothing", async () => {
    const world = defineNamedWorld();
    const resources = declareBus(world, "/");
    const events: ReconcilerEvent[] = [];
    const options = {
      dryRun: false,
      emit: (event: ReconcilerEvent) => void events.push(event),
    };
    const runtime = createRuntime(resources, "cbd-dry-run", options);

    await runtime.run("deploy-1");
    const before = await runtime.state.snapshot("bus");
    resources.splice(0, resources.length, ...declareBus(world, "/new/"));
    options.dryRun = true;
    world.calls.length = 0;
    events.length = 0;
    await runtime.run("dry-run");

    expect(world.calls).toEqual([]);
    expect(await runtime.state.snapshot("bus")).toEqual(before);
    expect(
      events
        .filter(
          (event) =>
            event.event === "reconciler.operation.lifecycle" &&
            event.status === "dry-run",
        )
        .map((event: any) => `${event.operation} ${event.resourceId}`),
    ).toEqual(["create bus", "delete bus"]);
    runtime.close();
  });

  describe("in a dependency cycle", () => {
    /**
     * Workers whose names deploy generates, and which bind each other by
     * name. The provider refuses the delete of a Worker that another Worker
     * binds, unless that Worker is one of the dependents that deploy passes
     * to the delete.
     */
    function defineWorkers() {
      const remote = new Map<string, { path: string; bindings: string[] }>();
      const calls: string[] = [];
      const labels = new Map<string, string>();
      const label = (name: string) => {
        if (!labels.has(name)) {
          const base = name.match(/^shop--prod--(.+)-[0-9a-f]{8}$/)![1]!;
          const count = [...labels.values()].filter((known) =>
            known.startsWith(`${base}#`),
          ).length;
          labels.set(name, `${base}#${count + 1}`);
        }
        return labels.get(name)!;
      };
      const put = (verb: string, params: any) => {
        const bindings: string[] = params.bindings ?? [];
        remote.set(params.name, { path: params.path, bindings });
        calls.push(
          `${verb} ${label(params.name)} [${bindings.map(label).join(", ")}]`,
        );
      };
      const Worker = resource({
        type: "test/durable/cbd-worker",
        deletes: false,
        provider: "test",
        deleteTakesDependents: true,
      })
        // Cast: see defineNamedWorld.
        .defineSchema({
          name: {
            propertyType: "param",
            presence: "required",
            primaryKey: true,
            value: v.string(),
            physicalName: { maxLength: 64 },
          },
          path: {
            propertyType: "param",
            presence: "required",
            immutable: true,
            value: v.string(),
          },
          bindings: {
            propertyType: "param",
            presence: "optional",
            value: v.array(v.string()),
            collect: (items: string[][]) => items.flat(),
          },
        } as any)
        .defineOperations({
          create: async (params: any) => put("create", params),
          update: async (_key: any, _patch: any, params: any) =>
            put("update", params),
          delete: async (
            key: any,
            _state: any,
            _context: any,
            deletion?: ResourceDeletion,
          ) => {
            const dependents = new Set(
              deletion?.dependents.map(({ params }) => params.name),
            );
            for (const [other, { bindings }] of remote) {
              if (dependents.has(other)) continue;
              if (other !== key.name && bindings.includes(key.name)) {
                throw new Error(
                  `${label(other)} still binds ${label(key.name)}`,
                );
              }
            }
            remote.delete(key.name);
            calls.push(`delete ${label(key.name)}`);
          },
        });
      const declare = (pathA: string) => {
        const a: BaseResource = new Worker("a", {
          config: { path: pathA } as any,
        });
        const b: BaseResource = new Worker("b", {
          config: { path: "/" } as any,
        });
        a.contribute({ bindings: [b.outputRef("name")] } as any);
        b.contribute({ bindings: [a.outputRef("name")] } as any);
        return [a, b];
      };
      return { calls, declare };
    }

    it("creates the replacement of a member first, and deletes the replaced member after the cycle is applied", async () => {
      const { calls, declare } = defineWorkers();
      const resources = declare("/");
      const events: ReconcilerEvent[] = [];
      const runtime = createRuntime(resources, "cbd-cycle", {
        emit: (event) => void events.push(event),
      });

      await runtime.run("deploy-1");
      resources.splice(0, resources.length, ...declare("/new/"));
      calls.length = 0;
      await runtime.run("deploy-2");

      // The replacement of the placeholder is created without its
      // contributions. The other member then moves to it, and the
      // placeholder's second node adds them.
      expect(calls).toEqual([
        "create a#2 []",
        "update b#1 [a#2]",
        "update a#2 [b#1]",
        "delete a#1",
      ]);
      expect(replaceDecisions(events)).toEqual({ a: "create-first" });
      expect(await runtime.state.get("a")).not.toHaveProperty("retired");
      runtime.close();
    });

    it("replaces two members that refer to each other in one deploy", async () => {
      const { calls, declare } = defineWorkers();
      const resources = declare("/");
      const runtime = createRuntime(resources, "cbd-cycle-two");

      await runtime.run("deploy-1");
      const both = () => {
        const [a, b] = declare("/new/");
        b!.config.path = "/new/";
        return [a!, b!];
      };
      resources.splice(0, resources.length, ...both());
      calls.length = 0;
      await runtime.run("deploy-2");

      // The retired members refer to each other, so neither can be deleted
      // first. Each delete is passed the other as a dependent.
      expect(calls).toEqual([
        "create a#2 []",
        "create b#2 [a#2]",
        "update a#2 [b#2]",
        "delete a#1",
        "delete b#1",
      ]);
      runtime.close();
    });
  });
});
