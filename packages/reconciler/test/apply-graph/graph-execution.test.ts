import * as v from "valibot";
import { REDELIVERY_DELAY_BASE } from "@notation/durable/runtime";
import {
  resource,
  ResourceAlreadyExistsError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  type BaseResource,
  type ResourceType,
} from "../helpers/resources";
import { describe, expect, it } from "vitest";
import * as durable from "../../src/durable";
import { createRuntime, readHolder } from "../helpers/deployment-runtime";

describe("apply graph", () => {
  const LEASE = 10 * REDELIVERY_DELAY_BASE;

  /**
   * A type whose create logs `start` and `end` calls, and waits for `gate`
   * when one is set.
   */
  function defineGated(type: string) {
    const calls: string[] = [];
    let gate: Promise<void> | undefined;
    let onStart: (name: string) => void = () => {};
    const Resource = resource({
      type: type as ResourceType,
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          calls.push(`start ${params.name}`);
          onStart(params.name);
          await gate;
          calls.push(`end ${params.name}`);
        },
        delete: async () => undefined,
      });
    const declare = (name: string, ...after: BaseResource[]) => {
      const instance: BaseResource = new Resource(name, {
        config: { name } as any,
      });
      for (const dependency of after) instance.dependOn(dependency);
      return instance;
    };
    return {
      calls,
      declare,
      /** Makes each create wait until the returned function is called. */
      hold() {
        let release!: () => void;
        gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        return () => {
          gate = undefined;
          release();
        };
      },
      /** Calls `listener` with the name of each create that starts. */
      onStart(listener: (name: string) => void) {
        onStart = listener;
      },
    };
  }

  /** Resolves once `count` creates have started. */
  function started(world: ReturnType<typeof defineGated>, count: number) {
    return new Promise<void>((resolve) => {
      let seen = 0;
      world.onStart(() => {
        seen += 1;
        if (seen === count) resolve();
      });
    });
  }

  it("runs independent resources at once, and a dependent once both are applied", async () => {
    const world = defineGated("test/durable/graph-parallel");
    const a = world.declare("a");
    const b = world.declare("b");
    const c = world.declare("c", a, b);
    const runtime = createRuntime([a, b, c], "graph-parallel");

    const release = world.hold();
    const both = started(world, 2);
    const run = runtime.run("deploy-1");
    await both;
    release();
    await run;

    expect(world.calls.slice(0, 2).sort()).toEqual(["start a", "start b"]);
    expect(world.calls.slice(2, 4).sort()).toEqual(["end a", "end b"]);
    expect(world.calls.slice(4)).toEqual(["start c", "end c"]);
    runtime.close();
  });

  it("changes one resource at a time with a concurrency of 1", async () => {
    const world = defineGated("test/durable/graph-serial");
    const resources = ["a", "b", "c"].map((name) => world.declare(name));
    const runtime = createRuntime(resources, "graph-serial", {
      concurrency: 1,
    });

    await runtime.run("deploy-1");

    expect(world.calls).toEqual([
      "start a",
      "end a",
      "start b",
      "end b",
      "start c",
      "end c",
    ]);
    runtime.close();
  });

  it("replays two nodes that finished in the same delivery, and runs the rest once, after a crash", async () => {
    const world = defineGated("test/durable/graph-replay-both");
    const a = world.declare("a");
    const b = world.declare("b");
    const c = world.declare("c", a, b);
    const d = world.declare("d", c);
    const runtime = createRuntime([a, b, c, d], "graph-replay-both", {
      crashAfterStep: "notation:deploy:c:create:remote:effect:0",
    });

    // a and b finish in the same delivery, then c, and the process dies.
    const release = world.hold();
    const both = started(world, 2);
    const run = runtime.run("deploy-1");
    await both;
    release();
    await expect(run).rejects.toThrow("simulated process crash");
    await runtime.abandon("deploy-1");
    await runtime.run("deploy-1");

    for (const name of ["a", "b", "c", "d"]) {
      expect(world.calls.filter((call) => call === `start ${name}`)).toEqual([
        `start ${name}`,
      ]);
      expect(await runtime.state.get(name)).toMatchObject({
        lastOperation: "create",
      });
    }
    expect(world.calls.slice(-2)).toEqual(["start d", "end d"]);
    runtime.close();
  });

  it("resumes in the middle of the graph after a redelivery, and repeats no operation", async () => {
    const world = defineGated("test/durable/graph-replay-middle");
    const a = world.declare("a");
    const b = world.declare("b", a);
    const c = world.declare("c", b);
    const other = world.declare("other");
    const late = world.declare("late", other);
    const runtime = createRuntime(
      [a, b, c, other, late],
      "graph-replay-middle",
      {
        crashAfterStep: "notation:deploy:b:create:remote:effect:0",
      },
    );

    await expect(runtime.run("deploy-1")).rejects.toThrow(
      "simulated process crash",
    );
    expect(await runtime.state.get("c")).toBeUndefined();
    await runtime.abandon("deploy-1");
    await runtime.run("deploy-1");

    for (const name of ["a", "b", "c", "other", "late"]) {
      expect(world.calls.filter((call) => call === `start ${name}`)).toEqual([
        `start ${name}`,
      ]);
      expect(await runtime.state.get(name)).toMatchObject({
        lastOperation: "create",
      });
    }
    runtime.close();
  });

  it("stops when the hold is lost while several nodes run, and no node starts another operation or writes its record", async () => {
    const world = defineGated("test/durable/graph-hold-lost");
    const a = world.declare("a");
    const b = world.declare("b");
    const c = world.declare("c");
    const after = world.declare("after", a, b, c);
    const runtime = createRuntime([a, b, c, after], "graph-hold-lost", {
      leaseDuration: LEASE,
    });

    // Another execution takes the hold while the three creates run.
    const release = world.hold();
    const all = started(world, 3);
    const run = runtime.run("asleep");
    await all;
    runtime.advance(LEASE * 2);
    await runtime.storeClient
      .store(durable.deploymentHoldStore, "graph-hold-lost")
      .update(() => ({
        holder: { executionId: "other", expiresAt: Date.now() + 60_000 },
      }));
    release();

    await expect(run).rejects.toMatchObject({
      name: "DeploymentHoldLostError",
    });
    expect(
      world.calls.filter((call) => call.startsWith("start")).sort(),
    ).toEqual(["start a", "start b", "start c"]);
    // The creates that were in flight finish, and their records have what
    // they made. A deploy that runs one operation at a time does the same
    // for its operation in flight. The node that found the hold lost wrote
    // no record.
    for (const name of ["a", "b", "c"]) {
      expect(await runtime.state.get(name)).toMatchObject({
        lastOperation: "create",
      });
    }
    expect(await runtime.state.get("after")).toBeUndefined();
    expect(await readHolder(runtime, "graph-hold-lost")).toBe("other");
    runtime.close();
  });

  it.each([false, true])(
    "restores the rule only after a confirmed refusal (lost reply: %s)",
    async (gone) => {
      const live = new Map<string, any>();
      const calls: string[] = [];
      const blocksType = "test/durable/graph-exception-bus" as ResourceType;
      const schema = {
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
        },
        path: {
          presence: "required",
          propertyType: "param",
          immutable: true,
          value: v.string(),
        },
        parent: {
          presence: "optional",
          propertyType: "param",
          value: v.string(),
        },
      } as any;
      let failDelete = false;
      const ops = {
        read: async (key: any) => {
          const current = live.get(key.name);
          if (!current) throw new ResourceNotFoundError(key.name);
          return current;
        },
        create: async (params: any) => {
          live.set(params.name, params);
          calls.push(`create ${params.name}`);
        },
        delete: async (key: any) => {
          if (failDelete && key.name === "bus") {
            if (gone) {
              live.delete(key.name);
              throw new Error("delete bus failed");
            }
            throw new ResourceDeletionRefusedError("delete bus failed");
          }
          live.delete(key.name);
          calls.push(`delete ${key.name}`);
        },
      };
      const Bus = resource({
        type: blocksType,
        deletes: false,
        provider: "test",
      })
        .defineSchema(schema)
        .defineOperations(ops as any);
      const Rule = resource({
        type: "test/durable/graph-exception-rule" as ResourceType,
        deletes: false,
        provider: "test",
        blocksDeleteOf: [blocksType],
      })
        .defineSchema(schema)
        .defineOperations(ops as any);
      const declare = (path: string) => {
        const bus: BaseResource = new Bus("bus", {
          config: { name: "bus", path } as any,
        });
        const rule: BaseResource = new Rule("rule", {
          config: {
            name: "rule",
            path: "/",
            parent: bus.outputRef("name"),
          } as any,
        });
        rule.dependOn(bus);
        return [bus, rule];
      };
      const resources = declare("/");
      const runtime = createRuntime(resources, "graph-exception");
      await runtime.run("deploy-1");
      calls.length = 0;

      resources.splice(0, 2, ...declare("/new/"));
      failDelete = true;
      const second = runtime.run("deploy-2");
      await expect(second).rejects.toThrow("delete bus failed");
      expect(calls).toEqual(
        gone ? ["delete rule"] : ["delete rule", "create rule"],
      );
      expect(live.has("rule")).toBe(!gone);
      expect(Boolean(await runtime.state.get("rule"))).toBe(!gone);
      expect(live.get("bus")?.path).toBe(gone ? undefined : "/");
      expect(Boolean((await runtime.state.get("bus"))?.pendingDelete)).toBe(
        gone,
      );
      runtime.close();
    },
  );

  it("creates a resource that a cascade deleted against the record of a dependency that did not run, after a redelivery", async () => {
    const calls: string[] = [];
    const blocksType =
      "test/durable/graph-exception-replay-bus" as ResourceType;
    const schema = {
      name: {
        presence: "required",
        propertyType: "param",
        primaryKey: true,
        value: v.string(),
      },
      path: {
        presence: "required",
        propertyType: "param",
        immutable: true,
        value: v.string(),
      },
      parent: {
        presence: "optional",
        propertyType: "param",
        value: v.string(),
      },
      peer: {
        presence: "optional",
        propertyType: "param",
        value: v.string(),
      },
    } as any;
    let failDelete = false;
    const ops = {
      create: async (params: any) => {
        if (params.name === "broken") throw new Error("create broken refused");
        calls.push(`create ${params.name}`);
      },
      delete: async (key: any) => {
        if (failDelete && key.name === "bus") {
          throw new Error("delete bus refused");
        }
        calls.push(`delete ${key.name}`);
      },
    };
    const Bus = resource({ type: blocksType, deletes: false, provider: "test" })
      .defineSchema(schema)
      .defineOperations(ops as any);
    const Rule = resource({
      type: "test/durable/graph-exception-replay-rule" as ResourceType,
      deletes: false,
      provider: "test",
      blocksDeleteOf: [blocksType],
    })
      .defineSchema(schema)
      .defineOperations(ops as any);
    const declare = (path: string, broken: boolean) => {
      const bus: BaseResource = new Bus("bus", {
        config: { name: "bus", path } as any,
      });
      const peer: BaseResource = new Bus("peer", {
        config: { name: "peer", path: "/" } as any,
      });
      const rule: BaseResource = new Rule("rule", {
        config: {
          name: "rule",
          path: "/",
          parent: bus.outputRef("name"),
          peer: peer.outputRef("name"),
        } as any,
      });
      rule.dependOn(bus);
      rule.dependOn(peer);
      if (!broken) return [bus, peer, rule];
      // The peer waits for a resource whose create fails, so no node of
      // the peer runs.
      const failing: BaseResource = new Bus("broken", {
        config: { name: "broken", path: "/" } as any,
      });
      peer.dependOn(failing);
      return [failing, bus, peer, rule];
    };
    const resources = declare("/", false);
    // Deploy 1 runs no `dependency-records` step.
    const runtime = createRuntime(resources, "graph-exception-replay", {
      crashAfterStep: "notation:deploy:rule:dependency-records",
    });
    await runtime.run("deploy-1");
    calls.length = 0;

    // The bus is replaced delete-first, so the rule is deleted first, and
    // the delete of the bus fails. The process stops once the rule has read
    // the records of its dependencies, so the redelivery replays validate,
    // which loaded the output of the peer on the first delivery.
    resources.splice(0, resources.length, ...declare("/new/", true));
    failDelete = true;
    await expect(runtime.run("deploy-2")).rejects.toThrow(
      "simulated process crash",
    );
    expect(calls).toEqual(["delete rule"]);
    // The redelivery runs in a new process, where no resource has output.
    for (const resource of resources) resource.setOutput(null as any);
    await runtime.abandon("deploy-2");
    await expect(runtime.run("deploy-2")).rejects.toThrow("delete bus refused");

    expect(calls).toEqual(["delete rule", "create rule"]);
    expect(await runtime.state.get("rule")).toMatchObject({
      params: { parent: "bus", peer: "peer" },
    });
    runtime.close();
  });

  it("fails the replace of a resource that it took over when records block its delete, and replaces it on the next deploy", async () => {
    const remote = new Map<string, { path: string; parent?: string }>();
    const calls: string[] = [];
    const busType = "test/durable/graph-takeover-bus" as ResourceType;
    const schema = {
      name: {
        presence: "required",
        propertyType: "param",
        primaryKey: true,
        value: v.string(),
      },
      path: {
        presence: "required",
        propertyType: "param",
        immutable: true,
        value: v.string(),
      },
      parent: {
        presence: "optional",
        propertyType: "param",
        value: v.string(),
      },
    } as any;
    const ops = {
      create: async (params: any) => {
        calls.push(`create ${params.name}`);
        if (remote.has(params.name)) {
          throw new ResourceAlreadyExistsError(`${params.name} already exists`);
        }
        remote.set(params.name, { path: params.path, parent: params.parent });
      },
      read: async (key: any) => {
        const found = remote.get(key.name);
        if (!found) throw new ResourceNotFoundError(`${key.name} not found`);
        return { name: key.name, ...found } as any;
      },
      delete: async (key: any) => {
        calls.push(`delete ${key.name}`);
        remote.delete(key.name);
      },
    };
    const Bus = resource({ type: busType, deletes: false, provider: "test" })
      .defineSchema(schema)
      .defineOperations(ops as any);
    const Rule = resource({
      type: "test/durable/graph-takeover-rule" as ResourceType,
      deletes: false,
      provider: "test",
      blocksDeleteOf: [busType],
    })
      .defineSchema(schema)
      .defineOperations(ops as any);
    const bus: BaseResource = new Bus("bus", {
      config: { name: "bus", path: "/" } as any,
    });
    const rule: BaseResource = new Rule("rule", {
      config: { name: "rule", path: "/", parent: bus.outputRef("name") } as any,
    });
    rule.dependOn(bus);
    const runtime = createRuntime([bus, rule], "graph-takeover");
    await runtime.run("deploy-1");
    calls.length = 0;

    // The bus has no record and another path, so its create takes it over
    // and then must replace it. The graph was built before the takeover, so
    // it has no node that deletes the rule first, and the replace fails.
    await runtime.storeClient.deleteStore({
      definition: durable.resourceStateStore,
      id: runtime.state.storeId("bus"),
    });
    remote.get("bus")!.path = "/elsewhere/";
    await expect(runtime.run("deploy-2")).rejects.toThrow(
      "Cannot replace bus in this deploy: create took over an existing bus whose param path differs from the code, and rule blocks its delete, as bus is replaced by deleting it first. Deploy can delete those records first only before it applies bus. The next deploy decides the replace before it applies bus, so it deletes rule first. Deploy again now.",
    );
    expect(calls).toEqual(["create bus"]);
    expect(await runtime.state.get("bus")).toMatchObject({
      params: { path: "/elsewhere/" },
    });

    calls.length = 0;
    await runtime.run("deploy-3");
    expect(calls).toEqual([
      "delete rule",
      "delete bus",
      "create bus",
      "create rule",
    ]);
    runtime.close();
  });
});
