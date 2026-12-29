import * as v from "valibot";
import {
  resource,
  ResourceAlreadyExistsError,
  ResourceNotFoundError,
  type BaseResource,
  type ResourceType,
} from "../helpers/resources";
import { describe, expect, it, vi } from "vitest";
import * as durable from "../../src/durable";
import type { ReconcilerEvent } from "../../src/events";
import { createRuntime } from "../helpers/deployment-runtime";
import { resourceStateRecord } from "../helpers/state-records";

describe("generated physical names", () => {
  const GENERATED = /^shop--prod--queue-orders-[0-9a-f]{8}$/;

  /**
   * A resource whose `name` deploy generates when config leaves it out. The
   * provider keeps one resource per name. `beforeCreate` runs when create is
   * called, before it makes anything. A generated name ends in `.fifo` when
   * `fifo` is true.
   */
  function defineGenerated(type: ResourceType) {
    const remote = new Map<string, { name: string; path: string }>();
    const calls: string[] = [];
    const control: { beforeCreate?: () => Promise<void> } = {};
    const Generated = resource({ type, deletes: false, provider: "test" })
      // Cast, as a resource without API types accepts no named key.
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
          physicalName: {
            maxLength: 64,
            ending: (params: Record<string, unknown>) =>
              params.fifo === true ? ".fifo" : "",
          },
        },
        path: {
          presence: "required",
          propertyType: "param",
          immutable: true,
          value: v.string(),
        },
        fifo: {
          presence: "optional",
          propertyType: "param",
          immutable: true,
          value: v.boolean(),
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          calls.push(`create:${params.name}`);
          await control.beforeCreate?.();
          if (remote.has(params.name)) {
            throw new ResourceAlreadyExistsError(
              `${params.name} already exists`,
            );
          }
          remote.set(params.name, { ...params });
        },
        read: async (key: any) => {
          const found = remote.get(key.name);
          if (!found) throw new ResourceNotFoundError(`${key.name} not found`);
          return { ...found };
        },
        delete: async (key: any) => {
          calls.push(`delete:${key.name}`);
          remote.delete(key.name);
        },
      });
    return { Generated, remote, calls, control };
  }

  it("generates a name from the app, stage, resource ID and a random instance, and records it before create is called", async () => {
    const { Generated, remote, control } = defineGenerated(
      "test/durable/name-generated",
    );
    const runtime = createRuntime(
      [new Generated("queue:orders", { config: { path: "/" } as any })],
      "name-generated",
    );
    let creating: Awaited<ReturnType<typeof runtime.state.get>>;
    control.beforeCreate = async () => {
      creating = await runtime.state.get("queue:orders");
    };

    await runtime.run("deploy-1");

    const [name] = [...remote.keys()];
    expect(name).toMatch(GENERATED);
    expect(creating).toMatchObject({
      lastOperation: "creating",
      params: { name, path: "/" },
      output: { name },
    });
    expect(await runtime.state.get("queue:orders")).toMatchObject({
      lastOperation: "create",
      config: { path: "/" },
      params: { name, path: "/" },
      output: { name },
    });
    runtime.close();
  });

  it("throws when config supplies the name, and creates nothing", async () => {
    const { Generated, calls } = defineGenerated("test/durable/name-provided");
    const runtime = createRuntime(
      [
        new Generated("queue:orders", {
          config: { name: "orders", path: "/" } as any,
        }),
      ],
      "name-provided",
    );

    await expect(runtime.run("deploy-1")).rejects.toThrow(
      'Resource "queue:orders" (test/durable/name-provided): the params supply "name", which has physicalName in the schema.',
    );
    expect(calls).toEqual([]);
    runtime.close();
  });

  it("throws when deriveParams supplies the name, and creates nothing", async () => {
    const { Generated, calls } = defineGenerated("test/durable/name-derived");
    const Derived = Generated.requireDependencies<{}>().deriveParams(
      ({ id }) => ({ name: `derived-${id}` }) as any,
    );
    const runtime = createRuntime(
      [new Derived("queue:orders", { config: { path: "/" } as any })],
      "name-derived",
    );

    await expect(runtime.run("deploy-1")).rejects.toThrow(
      'Resource "queue:orders" (test/durable/name-derived): the params supply "name", which has physicalName in the schema.',
    );
    expect(calls).toEqual([]);
    runtime.close();
  });

  it("keeps the recorded name on the next deploy, and decides noop", async () => {
    const { Generated, remote, calls } = defineGenerated(
      "test/durable/name-kept",
    );
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(
      [new Generated("queue:orders", { config: { path: "/" } as any })],
      "name-kept",
      { emit: (event) => void events.push(event) },
    );

    await runtime.run("deploy-1");
    const [name] = [...remote.keys()];
    await runtime.run("deploy-2");

    expect(calls).toEqual([`create:${name}`]);
    expect(
      events
        .filter((event) => event.event === "reconciler.deploy.decision")
        .map((event) => event.decision),
    ).toEqual(["create", "noop"]);
    expect(await runtime.state.get("queue:orders")).toMatchObject({
      params: { name },
    });
    runtime.close();
  });

  it("generates the same name when the execution is replayed after a crash", async () => {
    const { Generated, remote, calls } = defineGenerated(
      "test/durable/name-replay",
    );
    const runtime = createRuntime(
      [new Generated("queue:orders", { config: { path: "/" } as any })],
      "name-replay",
      {
        crashAfterStep: `notation:deploy:${encodeURIComponent("queue:orders")}:physical-names`,
      },
    );

    const random = vi.spyOn(globalThis.crypto, "getRandomValues");

    await expect(runtime.run("deploy-1")).rejects.toThrow(
      "simulated process crash",
    );
    expect(calls).toEqual([]);
    await runtime.run("deploy-1");

    expect(random).toHaveBeenCalledOnce();
    random.mockRestore();
    const [name] = [...remote.keys()];
    expect(name).toMatch(GENERATED);
    expect(calls).toEqual([`create:${name}`]);
    runtime.close();
  });

  it("uses the name in the creating record when a second deploy follows a crash during create", async () => {
    const { Generated, remote, calls } = defineGenerated(
      "test/durable/name-crash",
    );
    const resources = [
      new Generated("queue:orders", { config: { path: "/" } as any }),
    ];
    const runtime = createRuntime(resources, "name-crash", {
      crashAfterStep: `notation:deploy:${encodeURIComponent("queue:orders")}:create:remote:effect:0`,
    });
    await expect(runtime.run("deploy-1")).rejects.toThrow(
      "simulated process crash",
    );
    const creating = await runtime.state.get("queue:orders");
    expect(creating).toMatchObject({ lastOperation: "creating" });
    const name = creating!.params.name as string;
    expect([...remote.keys()]).toEqual([name]);

    // The first execution is abandoned, so the second can take the hold.
    await runtime.abandon("deploy-1");
    await runtime.run("deploy-2");

    // The read before the create finds the resource, so it is not created
    // again.
    expect(calls).toEqual([`create:${name}`]);
    expect([...remote.keys()]).toEqual([name]);
    expect(await runtime.state.get("queue:orders")).toMatchObject({
      lastOperation: "create",
      params: { name, path: "/" },
    });
    runtime.close();
  });

  it("creates a replacement with a new generated name, and then deletes the replaced resource", async () => {
    const { Generated, remote, calls } = defineGenerated(
      "test/durable/name-replace",
    );
    const resources = [
      new Generated("queue:orders", { config: { path: "/" } as any }),
    ];
    const runtime = createRuntime(resources, "name-replace");

    await runtime.run("deploy-1");
    const [first] = [...remote.keys()];
    resources[0] = new Generated("queue:orders", {
      config: { path: "/new/" } as any,
    });
    await runtime.run("deploy-2");

    const [second] = [...remote.keys()];
    expect(second).toMatch(GENERATED);
    expect(second).not.toBe(first);
    expect(calls).toEqual([
      `create:${first}`,
      `create:${second}`,
      `delete:${first}`,
    ]);
    expect(await runtime.state.get("queue:orders")).toMatchObject({
      params: { name: second, path: "/new/" },
      output: { name: second },
    });

    await runtime.run("deploy-3");
    expect([...remote.keys()]).toEqual([second]);
    runtime.close();
  });

  it("ends a generated name with the rule's ending when its param is true, on a create and on a replace", async () => {
    const { Generated, remote } = defineGenerated("test/durable/name-ending");
    const resources = [
      new Generated("queue:orders", {
        config: { path: "/", fifo: true } as any,
      }),
    ];
    const runtime = createRuntime(resources, "name-ending");
    const FIFO = /^shop--prod--queue-orders-[0-9a-f]{8}\.fifo$/;

    await runtime.run("deploy-1");
    const [first] = [...remote.keys()];
    expect(first).toMatch(FIFO);

    resources[0] = new Generated("queue:orders", {
      config: { path: "/new/", fifo: true } as any,
    });
    await runtime.run("deploy-2");
    const [second] = [...remote.keys()];
    expect(second).toMatch(FIFO);
    expect(second).not.toBe(first);

    // The ending follows the params of the replacement.
    resources[0] = new Generated("queue:orders", {
      config: { path: "/new/" } as any,
    });
    await runtime.run("deploy-3");
    expect([...remote.keys()]).toEqual([expect.stringMatching(GENERATED)]);
    runtime.close();
  });

  it("resolves a key made of a generated name and a dependency's generated name", async () => {
    const { Generated: Bus, remote: buses } = defineGenerated(
      "test/durable/name-key-bus",
    );
    const rules = new Map<string, Record<string, unknown>>();
    const Rule = resource({
      type: "test/durable/name-key-rule",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
          physicalName: { maxLength: 64 },
        },
        bus: {
          presence: "required",
          propertyType: "param",
          secondaryKey: true,
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          rules.set(`${params.bus}/${params.name}`, { ...params });
        },
        read: async (key: any) => {
          const found = rules.get(`${key.bus}/${key.name}`);
          if (!found) throw new ResourceNotFoundError("rule not found");
          return { ...found };
        },
        delete: async (key: any) => {
          rules.delete(`${key.bus}/${key.name}`);
        },
      })
      .requireDependencies<{ bus: BaseResource }>()
      .deriveParams(() => ({}));
    const bus = new Bus("bus:shop", { config: { path: "/" } as any });
    const rule = new Rule("rule:placed", {
      config: { bus: (bus as any).outputRef("name") } as any,
      dependencies: { bus },
    });
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime([bus, rule], "name-key", {
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");

    const [busName] = [...buses.keys()];
    expect(busName).toMatch(/^shop--prod--bus-shop-[0-9a-f]{8}$/);
    const [created] = [...rules.values()];
    expect(created).toEqual({
      name: expect.stringMatching(/^shop--prod--rule-placed-[0-9a-f]{8}$/),
      bus: busName,
    });
    expect(await runtime.state.get("rule:placed")).toMatchObject({
      output: { name: created!.name, bus: busName },
    });

    await runtime.run("deploy-2");
    expect(
      events
        .filter((event) => event.event === "reconciler.deploy.decision")
        .map((event) => event.decision),
    ).toEqual(["create", "create", "noop", "noop"]);
    runtime.close();
  });

  it("finds a resource by its generated name, before create and after a crash during create", async () => {
    const remote = new Map<string, { name: string }>();
    const calls: string[] = [];
    const Api = resource({
      type: "test/durable/name-find",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        id: {
          presence: "required",
          propertyType: "computed",
          primaryKey: true,
          value: v.string(),
        },
        name: {
          presence: "required",
          propertyType: "param",
          value: v.string(),
          physicalName: { maxLength: 64 },
        },
      } as any)
      .defineOperations({
        create: (async (params: any) => {
          calls.push(`create:${params.name}`);
          const id = `api-${remote.size + 1}`;
          remote.set(id, { name: params.name });
          return { id };
        }) as any,
        find: (async (params: any) => {
          calls.push(`find:${params.name}`);
          const found = [...remote].find(
            ([, item]) => item.name === params.name,
          );
          if (found) return { id: found[0] };
          throw new ResourceNotFoundError(`nothing is named ${params.name}`);
        }) as any,
        read: async (key: any) => {
          const found = remote.get(key.id);
          if (!found) throw new ResourceNotFoundError(`${key.id} not found`);
          return { id: key.id, ...found };
        },
        delete: async (key: any) => {
          remote.delete(key.id);
        },
      });
    const runtime = createRuntime([new Api("api:orders")], "name-find", {
      crashAfterStep: `notation:deploy:${encodeURIComponent("api:orders")}:create:remote:effect:0`,
    });

    await expect(runtime.run("deploy-1")).rejects.toThrow(
      "simulated process crash",
    );
    const [name] = [...remote.values()].map((item) => item.name);
    expect(name).toMatch(/^shop--prod--api-orders-[0-9a-f]{8}$/);
    expect(calls).toEqual([`find:${name}`, `create:${name}`]);

    await runtime.abandon("deploy-1");
    await runtime.run("deploy-2");

    // The second deploy takes the name from the "creating" record, so find
    // matches the API that the first deploy made.
    expect(calls).toEqual([`find:${name}`, `create:${name}`, `find:${name}`]);
    expect([...remote.keys()]).toEqual(["api-1"]);
    expect(await runtime.state.get("api:orders")).toMatchObject({
      lastOperation: "create",
      params: { name },
      output: { id: "api-1" },
    });
    runtime.close();
  });

  it("keeps the replaced resource retired when the create of a create-first replace takes over a resource that find finds", async () => {
    const remote = new Map<string, { name: string; path: string }>();
    const calls: string[] = [];
    const Api = resource({
      type: "test/durable/name-find-path",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        id: {
          presence: "required",
          propertyType: "computed",
          primaryKey: true,
          value: v.string(),
        },
        name: {
          presence: "required",
          propertyType: "param",
          value: v.string(),
          physicalName: { maxLength: 64 },
        },
        path: {
          presence: "required",
          propertyType: "param",
          immutable: true,
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: (async (params: any) => {
          const id = `api-${remote.size + 1}`;
          remote.set(id, { name: params.name, path: params.path });
          calls.push(`create ${id}`);
          return { id };
        }) as any,
        update: (async (key: any, _patch: any, params: any) => {
          remote.set(key.id, { name: params.name, path: params.path });
          calls.push(`update ${key.id}`);
        }) as any,
        // Matches on the path, so that it finds a resource that another
        // deploy made under another name.
        find: (async (params: any) => {
          const found = [...remote].find(
            ([, item]) => item.path === params.path,
          );
          if (found) return { id: found[0] };
          throw new ResourceNotFoundError(`nothing has ${params.path}`);
        }) as any,
        read: async (key: any) => {
          const found = remote.get(key.id);
          if (!found) throw new ResourceNotFoundError(`${key.id} not found`);
          return { id: key.id, ...found };
        },
        delete: async (key: any) => {
          remote.delete(key.id);
          calls.push(`delete ${key.id}`);
        },
      });
    const resources = [new Api("api", { config: { path: "/" } as any })];
    const runtime = createRuntime(resources, "name-find-retired");

    await runtime.run("deploy-1");
    remote.set("api-2", { name: "shop--prod--api-00000000", path: "/new/" });
    resources.splice(
      0,
      resources.length,
      new Api("api", { config: { path: "/new/" } as any }),
    );
    await runtime.run("deploy-2");

    // The takeover is followed by an update to the generated name.
    expect(calls).toEqual(["create api-1", "update api-2", "delete api-1"]);
    expect([...remote.keys()]).toEqual(["api-2"]);
    expect(await runtime.state.get("api")).toMatchObject({
      lastOperation: "update",
      output: { id: "api-2" },
    });
    expect(await runtime.state.get("api")).not.toHaveProperty("retired");
    runtime.close();
  });

  it("creates the placeholder of a cycle with a generated name, and keeps the name in the later passes", async () => {
    const remote = new Map<string, string[]>();
    const calls: string[] = [];
    const put = (verb: string, params: any) => {
      remote.set(params.name, params.bindings ?? []);
      calls.push(verb);
    };
    const Worker = resource({
      type: "test/durable/name-cycle",
      deletes: false,
      provider: "test",
    })
      // Cast, as a resource without API types accepts no named key.
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          primaryKey: true,
          value: v.string(),
          physicalName: { maxLength: 64 },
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
        delete: async (key: any) => void remote.delete(key.name),
      });
    const a: BaseResource = new Worker("a");
    const b: BaseResource = new Worker("b");
    a.contribute({ bindings: [b.outputRef("name")] } as any);
    b.contribute({ bindings: [a.outputRef("name")] } as any);
    const runtime = createRuntime([a, b], "name-cycle");

    await runtime.run("deploy-1");

    const nameA = (await runtime.state.get("a"))!.params.name as string;
    const nameB = (await runtime.state.get("b"))!.params.name as string;
    expect(nameA).toMatch(/^shop--prod--a-[0-9a-f]{8}$/);
    expect(nameB).toMatch(/^shop--prod--b-[0-9a-f]{8}$/);
    expect(calls).toEqual(["create", "create", "update"]);
    expect(remote).toEqual(
      new Map([
        [nameA, [nameB]],
        [nameB, [nameA]],
      ]),
    );

    calls.length = 0;
    await runtime.run("deploy-2");
    expect(calls).toEqual([]);
    runtime.close();
  });

  it("gives a new name to the replacement of a resource that deploy took over", async () => {
    const { Generated, remote, calls } = defineGenerated(
      "test/durable/name-takeover-replace",
    );
    const resources = [
      new Generated("queue:orders", { config: { path: "/" } as any }),
    ];
    const runtime = createRuntime(resources, "name-takeover-replace", {});
    // The record of a create that an earlier deploy did not finish. The
    // provider made the resource, with another path than config has now.
    const name = "shop--prod--queue-orders-0a1b2c3d";
    remote.set(name, { name, path: "/old/" });
    await runtime.storeClient
      .store(durable.resourceStateStore, runtime.state.storeId("queue:orders"))
      .update(() => ({
        ...resourceStateRecord("queue:orders"),
        type: "test/durable/name-takeover-replace",
        params: { name, path: "/old/" },
        output: { name },
        lastOperation: "creating" as const,
      }));

    await runtime.run("deploy-1");

    const [replacement] = [...remote.keys()];
    expect(replacement).toMatch(GENERATED);
    expect(replacement).not.toBe(name);
    expect(calls).toEqual([`create:${replacement}`, `delete:${name}`]);
    expect(await runtime.state.get("queue:orders")).toMatchObject({
      lastOperation: "create",
      params: { name: replacement, path: "/" },
    });
    runtime.close();
  });
});
