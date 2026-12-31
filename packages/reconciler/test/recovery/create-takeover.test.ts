import * as v from "valibot";
import {
  changeSignal,
  resource,
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  type BaseResource,
  type ResourceType,
} from "../helpers/resources";
import { describe, expect, it, vi } from "vitest";
import * as durable from "../../src/durable";
import type { ReconcilerEvent } from "../../src/events";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime, readHolder } from "../helpers/deployment-runtime";

describe("recoverable creates", () => {
  type NamedRemote = { name: string; path: string; description?: string };

  /**
   * A resource whose provider keeps one resource per name, as IAM keeps
   * roles, and refuses a second create of a name with
   * `ResourceAlreadyExistsError`. `hiddenReads` makes that many reads report
   * the resource as not found, as a provider whose reads lag behind does.
   */
  function defineNamed(type: ResourceType, requireCreateResult?: true) {
    const remote = new Map<string, NamedRemote>();
    const calls: string[] = [];
    const control: {
      onRead?: () => void;
      hiddenReads?: number;
      /** Create makes nothing, and throws this. */
      failCreate?: Error;
      keepOnDelete?: boolean;
      loseReply?: boolean;
      /** The params that read does not return. */
      unread?: string[];
    } = {};
    const Named = resource({
      type,
      deletes: false,
      provider: "test",
      requireCreateResult,
    })
      // Cast, as a resource without API types accepts no named key.
      .defineSchema({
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
        description: {
          presence: "optional",
          propertyType: "param",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          calls.push(`create:${params.name}`);
          if (control.failCreate) throw control.failCreate;
          if (remote.has(params.name)) {
            throw new ResourceAlreadyExistsError(
              `${params.name} already exists`,
            );
          }
          remote.set(params.name, { ...params });
          if (control.loseReply) {
            throw new ResourceCreationUnknownError("lost reply");
          }
        },
        read: async (key: any) => {
          control.onRead?.();
          const found = remote.get(key.name);
          if (control.hiddenReads) {
            control.hiddenReads -= 1;
            throw new ResourceNotFoundError(`${key.name} not visible yet`);
          }
          if (!found) throw new ResourceNotFoundError(`${key.name} not found`);
          const result: Record<string, unknown> = { ...found };
          for (const name of control.unread ?? []) delete result[name];
          return result;
        },
        update: async (key: any, patch: any) => {
          calls.push(`update:${key.name}:${JSON.stringify(patch)}`);
          Object.assign(remote.get(key.name)!, patch);
        },
        delete: async (key: any) => {
          calls.push(`delete:${key.name}`);
          if (control.keepOnDelete) return;
          remote.delete(key.name);
        },
      });
    return { Named, remote, calls, control };
  }

  /**
   * A resource whose key, `url`, the provider assigns. `find` matches on the
   * name, and fails when several resources have it. With `refusesDuplicate`,
   * the provider refuses a second create of a name, as API Gateway refuses a
   * second route with one route key. Without it, the provider makes a new
   * resource on each create, as API Gateway makes a new API.
   * `dropDescription` makes create set an empty description, as a rule's
   * create can stop before it puts the targets. `hiddenFinds` makes that
   * many finds report no resource, as a provider whose lists lag behind
   * does. `createPaths` holds the path that each create stores in place of
   * the one in params.
   */
  function defineComputedKey(type: ResourceType, refusesDuplicate: boolean) {
    const remote = new Map<
      string,
      { name: string; path?: string; description?: string }
    >();
    const calls: string[] = [];
    const control: {
      dropDescription?: boolean;
      hiddenFinds?: number;
      createPaths?: string[];
      keepOnDelete?: boolean;
      /** The params that read does not return. */
      unread?: string[];
    } = {};
    let next = 0;
    const Computed = resource({ type, deletes: false, provider: "test" })
      .defineSchema({
        url: {
          presence: "required",
          propertyType: "computed",
          primaryKey: true,
          value: v.string(),
        },
        name: {
          presence: "required",
          propertyType: "param",
          value: v.string(),
        },
        path: {
          presence: "optional",
          propertyType: "param",
          immutable: true,
          value: v.string(),
        },
        description: {
          presence: "optional",
          propertyType: "param",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: (async (params: any) => {
          calls.push(`create:${params.name}`);
          const existing = [...remote.values()].some(
            (item) => item.name === params.name,
          );
          if (refusesDuplicate && existing) {
            throw new ResourceAlreadyExistsError(`${params.name} exists`);
          }
          const url = `${params.name}/${next++}`;
          const { description, ...rest } = params;
          const path = control.createPaths?.shift();
          remote.set(url, {
            ...rest,
            ...(path ? { path } : {}),
            ...(control.dropDescription
              ? { description: "" }
              : { description }),
          });
          return { url };
        }) as any,
        find: (async (params: any) => {
          if (control.hiddenFinds) {
            control.hiddenFinds -= 1;
            throw new ResourceNotFoundError(`${params.name} not listed yet`);
          }
          const urls = [...remote]
            .filter(([, item]) => item.name === params.name)
            .map(([url]) => url);
          if (urls.length > 1) {
            throw new Error(`several resources are named ${params.name}`);
          }
          if (urls.length === 1) return { url: urls[0] };
          throw new ResourceNotFoundError(`nothing is named ${params.name}`);
        }) as any,
        read: async (key: any) => {
          const found = remote.get(key.url);
          if (!found) throw new ResourceNotFoundError(`${key.url} not found`);
          const result: Record<string, unknown> = { url: key.url, ...found };
          for (const name of control.unread ?? []) delete result[name];
          return result;
        },
        update: async (key: any, patch: any) => {
          calls.push(`update:${key.url}:${JSON.stringify(patch)}`);
          Object.assign(remote.get(key.url)!, patch);
        },
        delete: async (key: any) => {
          calls.push(`delete:${key.url}`);
          if (control.keepOnDelete) return;
          remote.delete(key.url);
        },
      });
    return { Computed, remote, calls, control };
  }

  /**
   * A resource whose key the provider assigns, with no `find`, as an API
   * Gateway integration.
   */
  function defineAssigned(type: ResourceType) {
    const calls: string[] = [];
    const Assigned = resource({ type, deletes: false, provider: "test" })
      .defineSchema({
        remoteId: {
          value: v.string(),
          presence: "required",
          propertyType: "computed",
          primaryKey: true,
        },
      } as any)
      .defineOperations({
        create: (async () => {
          calls.push("create");
          return { remoteId: "integration-1" };
        }) as any,
        delete: async (key: any) => {
          calls.push(`delete:${key.remoteId}`);
        },
      });
    return { Assigned, calls };
  }

  /**
   * A resource whose key the provider assigns, and whose create the provider
   * refuses because the resource exists.
   */
  function defineRefused(type: ResourceType, find?: () => Promise<unknown>) {
    const read = vi.fn(async () => ({ remoteId: "remote-1" }));
    const Refused = resource({ type, deletes: false, provider: "test" })
      .defineSchema({
        remoteId: {
          value: v.string(),
          presence: "required",
          propertyType: "computed",
          primaryKey: true,
        },
      } as any)
      .defineOperations({
        create: async () => {
          throw new ResourceAlreadyExistsError("the resource exists");
        },
        ...(find ? { find: find as any } : {}),
        read,
        delete: async () => undefined,
      });
    return { Refused, read };
  }

  it("does not adopt or destroy an unconfirmed named resource", async () => {
    const { Named, remote, calls, control } = defineNamed(
      "test/durable/unconfirmed",
      true,
    );
    const runtime = createRuntime(
      [new Named("role", { config: { name: "app", path: "/" } as any })],
      "unconfirmed",
    );
    try {
      control.loseReply = true;
      await expect(runtime.run("first")).rejects.toThrow("lost reply");
      await expect(runtime.run("second")).rejects.toThrow("already exists");
      expect(await runtime.state.get("role")).toMatchObject({
        lastOperation: "creating",
      });
      await expect(runtime.destroy("destroy")).rejects.toThrow(
        "Cannot confirm",
      );
      expect(calls).toEqual(["create:app", "create:app"]);
      expect(remote.size).toBe(1);
      remote.clear();
      await runtime.destroy("retry");
      expect(await runtime.state.get("role")).toBeUndefined();
    } finally {
      runtime.close();
    }
  });

  it("guards provider requests during lookup after a lost create reply", async () => {
    const { Named, control } = defineNamed("test/durable/lookup-hold");
    const runtime = createRuntime(
      [new Named("role", { config: { name: "app", path: "/" } as any })],
      "lookup-hold",
    );
    try {
      control.loseReply = true;
      expect((await runtime.run("first")).status).toBe("suspended");
      const guarded: boolean[] = [];
      control.onRead = () => guarded.push(changeSignal() !== undefined);
      runtime.advance(1_000);
      await runtime.run("first");
      expect(guarded.length).toBeGreaterThan(0);
      expect(guarded).not.toContain(false);
    } finally {
      runtime.close();
    }
  });

  it("takes over a resource that an abandoned execution's create made", async () => {
    const { Named, remote, calls } = defineNamed("test/durable/takeover-noop");
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(
      [new Named("role", { config: { name: "app", path: "/" } as any })],
      "takeover-noop",
      { failSettle: 1, emit: (event) => void events.push(event) },
    );

    await expect(runtime.run("deploy-1")).rejects.toMatchObject({
      name: "InfrastructureError",
    });
    expect(await runtime.state.get("role")).toMatchObject({
      lastOperation: "creating",
      output: { name: "app" },
    });

    await runtime.abandon("deploy-1");
    events.length = 0;
    await runtime.run("deploy-2");

    // The create starts from the "creating" record, so it reads the resource
    // first, and takes it over without creating it again.
    expect(calls).toEqual(["create:app"]);
    expect(remote.size).toBe(1);
    expect(await runtime.state.get("role")).toMatchObject({
      lastOperation: "create",
      params: { name: "app", path: "/" },
      output: { name: "app", path: "/" },
    });
    expect(
      events
        .filter((event) => event.event === "reconciler.deploy.decision")
        .map((event) => event.decision),
    ).toEqual(["create", "noop"]);
    expect(events).toContainEqual(
      expect.objectContaining({
        operation: "create",
        status: "success",
        reason: "taken-over",
      }),
    );
    runtime.close();
  });

  it("takes over a resource that existed before the create, and updates it", async () => {
    // As Lambda makes a function's log group when the function first logs.
    const { Named, remote, calls } = defineNamed(
      "test/durable/takeover-existing",
    );
    remote.set("app", { name: "app", path: "/", description: "old" });
    const runtime = createRuntime(
      [
        new Named("log-group", {
          config: { name: "app", path: "/", description: "new" } as any,
        }),
      ],
      "takeover-existing",
    );

    await runtime.run("deploy-1");

    expect(calls).toEqual(["create:app", 'update:app:{"description":"new"}']);
    expect(await runtime.state.get("log-group")).toMatchObject({
      lastOperation: "update",
      params: { name: "app", path: "/", description: "new" },
    });
    runtime.close();
  });

  it("takes over a resource and updates a param that config leaves unset to its default", async () => {
    const remote = new Map<string, { name: string; retention?: number }>([
      ["app", { name: "app", retention: 30 }],
    ]);
    const calls: string[] = [];
    const Retained = resource({
      type: "test/durable/takeover-default",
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
        retention: {
          presence: "optional",
          propertyType: "param",
          value: v.nullable(v.number()),
          default: null,
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          calls.push(`create:${params.name}`);
          throw new ResourceAlreadyExistsError(`${params.name} already exists`);
        },
        read: async (key: any) => ({
          name: key.name,
          retention: remote.get(key.name)!.retention ?? null,
        }),
        update: async (key: any, patch: any) => {
          calls.push(`update:${key.name}:${JSON.stringify(patch)}`);
          if (patch.retention === null) delete remote.get(key.name)!.retention;
        },
        delete: async () => undefined,
      });
    const runtime = createRuntime(
      [new Retained("log-group", { config: { name: "app" } as any })],
      "takeover-default",
    );

    await runtime.run("deploy-1");

    expect(calls).toEqual(["create:app", 'update:app:{"retention":null}']);
    expect(remote.get("app")).toEqual({ name: "app" });
    runtime.close();
  });

  it("updates a param of a resource it took over that the read does not return", async () => {
    const { Named, remote, calls, control } = defineNamed(
      "test/durable/takeover-unread",
    );
    control.unread = ["description"];
    remote.set("app", { name: "app", path: "/", description: "old" });
    const runtime = createRuntime(
      [
        new Named("role", {
          config: { name: "app", path: "/", description: "new" } as any,
        }),
      ],
      "takeover-unread",
    );

    await runtime.run("deploy-1");

    expect(calls).toEqual(["create:app", 'update:app:{"description":"new"}']);
    expect(remote.get("app")).toMatchObject({ description: "new" });
    expect(await runtime.state.get("role")).toMatchObject({
      lastOperation: "update",
      params: { description: "new" },
    });
    runtime.close();
  });

  it("keeps a resource it took over whose immutable param the read does not return", async () => {
    const { Named, remote, calls, control } = defineNamed(
      "test/durable/takeover-unread-immutable",
    );
    control.unread = ["path"];
    remote.set("app", { name: "app", path: "/elsewhere/" });
    const runtime = createRuntime(
      [new Named("role", { config: { name: "app", path: "/" } as any })],
      "takeover-unread-immutable",
    );

    await runtime.run("deploy-1");

    expect(calls).toEqual(["create:app"]);
    expect(await runtime.state.get("role")).toMatchObject({
      lastOperation: "create",
      params: { name: "app", path: "/" },
    });
    runtime.close();
  });

  it("keeps a resource it took over whose immutable param reads as invalid", async () => {
    const { Named, remote, calls } = defineNamed(
      "test/durable/takeover-invalid-immutable",
    );
    remote.set("app", { name: "app", path: 7 as any });
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(
      [new Named("role", { config: { name: "app", path: "/" } as any })],
      "takeover-invalid-immutable",
      { emit: (event) => void events.push(event) },
    );

    await runtime.run("deploy-1");
    await runtime.run("deploy-2");

    expect(events).toContainEqual(
      expect.objectContaining({
        event: "reconciler.read.invalid-value",
        resourceId: "role",
        field: "path",
      }),
    );
    expect(calls).toEqual(["create:app"]);
    expect(
      events
        .filter((event) => event.event === "reconciler.deploy.decision")
        .map((event) => event.decision),
    ).toEqual(["create", "noop", "noop"]);
    expect(await runtime.state.get("role")).toMatchObject({
      lastOperation: "create",
      params: { name: "app", path: "/" },
    });
    runtime.close();
  });

  it("replaces a resource it took over whose immutable param differs from config", async () => {
    const { Named, remote, calls } = defineNamed(
      "test/durable/takeover-replace",
    );
    remote.set("app", { name: "app", path: "/elsewhere/" });
    const runtime = createRuntime(
      [new Named("route", { config: { name: "app", path: "/" } as any })],
      "takeover-replace",
    );

    await runtime.run("deploy-1");

    expect(calls).toEqual(["create:app", "delete:app", "create:app"]);
    expect(remote.get("app")).toMatchObject({ path: "/" });
    expect(await runtime.state.get("route")).toMatchObject({
      lastOperation: "create",
      params: { path: "/" },
    });
    expect(await readHolder(runtime, "takeover-replace")).toBeNull();
    runtime.close();
  });

  describe("the create of a replacement", () => {
    it("does not take over the resource it replaces, and writes the record of that resource back", async () => {
      const { Named, remote, calls, control } = defineNamed(
        "test/durable/replacement-exists",
      );
      // A takeover would record the replaced resource with the new path.
      control.unread = ["path"];
      const resources: BaseResource[] = [
        new Named("role", { config: { name: "app", path: "/" } as any }),
      ];
      const runtime = createRuntime(resources, "replacement-exists");
      await runtime.run("deploy-1");
      const { version: _, ...recorded } = (await runtime.state.get("role"))!;

      // The delete reports success, but the resource stays.
      control.keepOnDelete = true;
      resources[0] = new Named("role", {
        config: { name: "app", path: "/other/" } as any,
      });
      await expect(runtime.run("deploy-2")).rejects.toMatchObject({
        name: "ResourceAlreadyExistsError",
        message: expect.stringContaining(
          "Cannot create the replacement of role: a resource with the key " +
            "of the resource that it replaces exists after the delete.",
        ),
      });

      expect(calls).toEqual(["create:app", "delete:app", "create:app"]);
      expect(remote.get("app")).toMatchObject({ path: "/" });
      expect(await runtime.state.get("role")).toMatchObject(recorded);

      // The next deploy replaces the resource again.
      control.keepOnDelete = false;
      await runtime.run("deploy-3");

      expect(calls.slice(3)).toEqual(["delete:app", "create:app"]);
      expect(remote.get("app")).toMatchObject({ path: "/other/" });
      expect(await runtime.state.get("role")).toMatchObject({
        lastOperation: "create",
        params: { path: "/other/" },
      });
      runtime.close();
    });

    it("does not take over a resource that its lookup found after an unknown outcome", async () => {
      const { Named, remote, calls, control } = defineNamed(
        "test/durable/replacement-lookup",
      );
      const resources: BaseResource[] = [
        new Named("role", { config: { name: "app", path: "/" } as any }),
      ];
      const runtime = createRuntime(resources, "replacement-lookup");
      await runtime.run("deploy-1");
      const { version: _, ...recorded } = (await runtime.state.get("role"))!;

      // The delete leaves the resource, and the create makes nothing.
      control.keepOnDelete = true;
      control.failCreate = new ResourceCreationUnknownError("socket timed out");
      resources[0] = new Named("role", {
        config: { name: "app", path: "/other/" } as any,
      });
      await expect(runtime.run("deploy-2")).resolves.toMatchObject({
        status: "suspended",
      });
      runtime.advance(1_000);
      await expect(runtime.run("deploy-2")).rejects.toMatchObject({
        name: "ResourceAlreadyExistsError",
        message: expect.stringContaining(
          "Cannot create the replacement of role",
        ),
      });

      expect(calls).toEqual(["create:app", "delete:app", "create:app"]);
      expect(await runtime.state.get("role")).toMatchObject(recorded);

      // The next deploy replaces the resource again.
      control.keepOnDelete = false;
      control.failCreate = undefined;
      await runtime.run("deploy-3");

      expect(calls.slice(3)).toEqual(["delete:app", "create:app"]);
      expect(remote.get("app")).toMatchObject({ path: "/other/" });
      expect(await runtime.state.get("role")).toMatchObject({
        lastOperation: "create",
        params: { path: "/other/" },
      });
      runtime.close();
    });

    it("keeps the dependencies of a replacement that lost its reply at the old key", async () => {
      const { Named, remote, control } = defineNamed("test/durable/lost-link");
      const item = (name: string, path = "/") =>
        new Named(name, { config: { name, path } as any });
      const target = item("target");
      const resources = [target, item("app")];
      const runtime = createRuntime(resources, "lost-link");
      await runtime.run("first");

      const replacement = item("app", "/new");
      replacement.dependOn(target);
      resources[1] = replacement;
      control.loseReply = true;
      await expect(runtime.run("second")).resolves.toMatchObject({
        status: "suspended",
      });
      runtime.advance(1_000);
      await expect(runtime.run("second")).rejects.toThrow(
        "Cannot create the replacement",
      );
      expect(remote.get("app")?.path).toBe("/new");
      const record = await runtime.state.get("app");
      expect(record?.pendingUpdate?.dependsOn).toContain("target");
      control.loseReply = false;
      await runtime.run("third");
      expect((await runtime.state.get("app"))?.dependsOn).toEqual(["target"]);
      runtime.close();
    });

    it("takes over an existing resource with another key", async () => {
      const { Named, remote, calls } = defineNamed(
        "test/durable/replacement-other-key",
      );
      const resources: BaseResource[] = [
        new Named("role", { config: { name: "app", path: "/" } as any }),
      ];
      const runtime = createRuntime(resources, "replacement-other-key");
      await runtime.run("deploy-1");

      remote.set("app-2", { name: "app-2", path: "/", description: "old" });
      resources[0] = new Named("role", {
        config: { name: "app-2", path: "/", description: "new" } as any,
      });
      await runtime.run("deploy-2");

      expect(calls).toEqual([
        "create:app",
        "delete:app",
        "create:app-2",
        'update:app-2:{"description":"new"}',
      ]);
      expect([...remote.keys()]).toEqual(["app-2"]);
      expect(await runtime.state.get("role")).toMatchObject({
        lastOperation: "update",
        params: { name: "app-2", path: "/", description: "new" },
      });
      runtime.close();
    });

    it("creates the replacement when find no longer returns the replaced resource", async () => {
      const { Computed, remote, calls } = defineComputedKey(
        "test/durable/replacement-find-clear",
        false,
      );
      const resources: BaseResource[] = [
        new Computed("api", { config: { name: "app", path: "/" } as any }),
      ];
      const runtime = createRuntime(resources, "replacement-find-clear");
      await runtime.run("deploy-1");

      resources[0] = new Computed("api", {
        config: { name: "app", path: "/other/" } as any,
      });
      await runtime.run("deploy-2");

      expect(calls).toEqual(["create:app", "delete:app/0", "create:app"]);
      expect([...remote.keys()]).toEqual(["app/1"]);
      expect(await runtime.state.get("api")).toMatchObject({
        lastOperation: "create",
        params: { path: "/other/" },
        output: { url: "app/1" },
      });
      runtime.close();
    });

    it("does not take over the resource it replaces when find returns it before the create", async () => {
      const { Computed, remote, calls, control } = defineComputedKey(
        "test/durable/replacement-found",
        false,
      );
      const resources: BaseResource[] = [
        new Computed("api", { config: { name: "app", path: "/" } as any }),
      ];
      const runtime = createRuntime(resources, "replacement-found");
      await runtime.run("deploy-1");
      const { version: _, ...recorded } = (await runtime.state.get("api"))!;

      // The delete reports success, but the resource stays.
      control.keepOnDelete = true;
      resources[0] = new Computed("api", {
        config: { name: "app", path: "/other/" } as any,
      });
      await expect(runtime.run("deploy-2")).rejects.toMatchObject({
        name: "ResourceAlreadyExistsError",
        message: expect.stringContaining(
          "Cannot create the replacement of api",
        ),
      });

      expect(calls).toEqual(["create:app", "delete:app/0"]);
      expect([...remote.keys()]).toEqual(["app/0"]);
      expect(await runtime.state.get("api")).toMatchObject(recorded);
      runtime.close();
    });

    it("writes the record of the replaced resource back when the provider reports that the replacement exists and find matches several resources", async () => {
      const { Computed, remote, calls, control } = defineComputedKey(
        "test/durable/replacement-several",
        true,
      );
      const resources: BaseResource[] = [
        new Computed("route", { config: { name: "app", path: "/" } as any }),
      ];
      const runtime = createRuntime(resources, "replacement-several");
      await runtime.run("deploy-1");
      const { version: _, ...recorded } = (await runtime.state.get("route"))!;

      remote.set("app/b", { name: "app" });
      remote.set("app/c", { name: "app" });
      // The find before the create does not list the resources yet.
      control.hiddenFinds = 1;
      resources[0] = new Computed("route", {
        config: { name: "app", path: "/other/" } as any,
      });
      await expect(runtime.run("deploy-2")).rejects.toThrow(
        "several resources are named app",
      );

      expect(calls).toEqual(["create:app", "delete:app/0", "create:app"]);
      expect(await runtime.state.get("route")).toMatchObject(recorded);
      runtime.close();
    });
  });

  describe("a takeover that follows the replace of a resource that deploy took over", () => {
    function stateWriteKeys(
      runtime: ReturnType<typeof createRuntime>,
      id: string,
    ) {
      const rows = runtime.database
        .query(
          "SELECT step_key FROM store_applied_steps WHERE store_name = $storeName AND store_id = $storeId",
        )
        .all({
          $storeName: durable.resourceStateStore.name,
          $storeId: runtime.state.storeId(id),
        }) as { step_key: string }[];
      return rows.map((row) => row.step_key);
    }

    /**
     * Deploys an API that exists as app/a with another path. Deploy takes
     * app/a over and replaces it. The process dies after the create of the
     * replacement made app/0, and the lookup of that create finds app/0.
     */
    async function deployOverExisting(deploymentId: string) {
      const fixture = defineComputedKey(`test/durable/${deploymentId}`, false);
      fixture.control.unread = ["description"];
      fixture.remote.set("app/a", { name: "app", path: "/old/" });
      const runtime = createRuntime(
        [
          new fixture.Computed("api", {
            config: { name: "app", path: "/", description: "new" } as any,
          }),
        ],
        deploymentId,
        { failSettle: 1 },
      );
      return { ...fixture, runtime };
    }

    it("takes over the replacement that its lookup found, and updates it", async () => {
      const { remote, calls, runtime } =
        await deployOverExisting("nested-takeover");

      await expect(runtime.run("deploy-1")).rejects.toMatchObject({
        name: "InfrastructureError",
      });
      await runtime.run("deploy-1");

      expect(calls).toEqual([
        "delete:app/a",
        "create:app",
        'update:app/0:{"description":"new"}',
      ]);
      expect([...remote.keys()]).toEqual(["app/0"]);
      expect(await runtime.state.get("api")).toMatchObject({
        lastOperation: "update",
        params: { name: "app", path: "/", description: "new" },
        output: { url: "app/0" },
      });
      expect(stateWriteKeys(runtime, "api")).toEqual(
        expect.arrayContaining([
          "state:persist:api:taken-over:after-takeover",
          "state:persist:api:after-takeover:after-takeover",
        ]),
      );
      runtime.close();
    });

    it("replaces the replacement that it took over, under effect IDs of its own", async () => {
      const { remote, calls, control, runtime } =
        await deployOverExisting("nested-replace");
      // The provider stores another path for the first replacement.
      control.createPaths = ["/wrong/"];

      await expect(runtime.run("deploy-1")).rejects.toMatchObject({
        name: "InfrastructureError",
      });
      await runtime.run("deploy-1");

      expect(calls).toEqual([
        "delete:app/a",
        "create:app",
        "delete:app/0",
        "create:app",
      ]);
      expect([...remote.keys()]).toEqual(["app/1"]);
      expect(await runtime.state.get("api")).toMatchObject({
        lastOperation: "create",
        output: { url: "app/1" },
      });
      const effectId = (executionId: string) =>
        `notation:create:${encodeURIComponent(executionId)}:api:0`;
      expect(
        await runtime.runtime.effects.getEffect(
          effectId("deploy-1/taken-over/taken-over"),
        ),
      ).toMatchObject({ status: "settled" });
      expect(
        await runtime.runtime.effects.getEffect(effectId("deploy-1")),
      ).toBeUndefined();
      runtime.close();
    });
  });

  describe("a resource whose key the provider assigns", () => {
    it("is not taken over when its class has no find", async () => {
      const { Refused, read } = defineRefused("test/durable/exists-no-find");
      const runtime = createRuntime(
        [new Refused("integration")],
        "exists-no-find",
      );

      await expect(runtime.run("deploy-1")).rejects.toMatchObject({
        name: "ResourceAlreadyExistsError",
        message:
          "Cannot create integration: the resource exists. Deploy " +
          "cannot take over the existing resource, because the provider " +
          "assigns its key, and test/durable/exists-no-find has no find " +
          "operation to look the key up.",
      });
      expect(read).not.toHaveBeenCalled();
      expect(await runtime.state.get("integration")).toBeUndefined();
      runtime.close();
    });

    it("is not created or taken over when find matches several resources", async () => {
      const { Computed, remote, calls } = defineComputedKey(
        "test/durable/find-several",
        false,
      );
      remote.set("app/a", { name: "app" });
      remote.set("app/b", { name: "app" });
      const runtime = createRuntime(
        [new Computed("api", { config: { name: "app" } as any })],
        "find-several",
      );

      await expect(runtime.run("deploy-1")).rejects.toThrow(
        "several resources are named app",
      );

      expect(calls).toEqual([]);
      expect(await runtime.state.get("api")).toBeUndefined();
      runtime.close();
    });

    it("leaves no creating record when the provider reports that it exists and find then matches several resources", async () => {
      // The find before the create runs before the resources are listed.
      const find = vi
        .fn()
        .mockRejectedValueOnce(
          new ResourceNotFoundError("nothing is named app"),
        )
        .mockRejectedValue(new Error("several resources are named app"));
      const { Refused, read } = defineRefused(
        "test/durable/exists-several",
        find,
      );
      const runtime = createRuntime([new Refused("route")], "exists-several");

      await expect(runtime.run("deploy-1")).rejects.toThrow(
        "several resources are named app",
      );

      expect(find).toHaveBeenCalledTimes(2);
      expect(read).not.toHaveBeenCalled();
      expect(await runtime.state.get("route")).toBeUndefined();
      runtime.close();
    });

    it("is not created again or taken over when find matches several resources for a creating record", async () => {
      const { Computed, remote, calls } = defineComputedKey(
        "test/durable/creating-several",
        false,
      );
      const runtime = createRuntime(
        [new Computed("api", { config: { name: "app" } as any })],
        "creating-several",
        { failSettle: 1 },
      );

      await expect(runtime.run("deploy-1")).rejects.toMatchObject({
        name: "InfrastructureError",
      });
      remote.set("app/other", { name: "app" });
      await runtime.abandon("deploy-1");
      await expect(runtime.run("deploy-2")).rejects.toThrow(
        "several resources are named app",
      );

      expect(calls).toEqual(["create:app"]);
      expect(await runtime.state.get("api")).toMatchObject({
        lastOperation: "creating",
      });
      runtime.close();
    });

    it("fails the create when the provider reports that it exists and find does not find it", async () => {
      const find = vi.fn(async () => {
        throw new ResourceNotFoundError("nothing is named app");
      });
      const { Refused, read } = defineRefused(
        "test/durable/exists-unfound",
        find,
      );
      const runtime = createRuntime([new Refused("route")], "exists-unfound");

      await expect(runtime.run("deploy-1")).rejects.toMatchObject({
        name: "ResourceAlreadyExistsError",
        message: expect.stringContaining("find did not find the resource"),
      });
      // Before the create, and after the provider refused it.
      expect(find).toHaveBeenCalledTimes(2);
      expect(read).not.toHaveBeenCalled();
      expect(await runtime.state.get("route")).toBeUndefined();
      runtime.close();
    });

    it("is taken over through find when the provider reports that it exists", async () => {
      const { Computed, remote, calls, control } = defineComputedKey(
        "test/durable/exists-found",
        true,
      );
      remote.set("app/a", { name: "app", description: "old" });
      // The find before the create does not list the resource yet.
      control.hiddenFinds = 1;
      const runtime = createRuntime(
        [
          new Computed("route", {
            config: { name: "app", description: "new" } as any,
          }),
        ],
        "exists-found",
      );

      await runtime.run("deploy-1");

      expect(calls).toEqual([
        "create:app",
        'update:app/a:{"description":"new"}',
      ]);
      expect(await runtime.state.get("route")).toMatchObject({
        lastOperation: "update",
        output: { url: "app/a" },
      });
      runtime.close();
    });

    it("is taken over through find before a create with no record makes it again", async () => {
      // As an API whose record was lost: CreateApi would make a second API
      // with the same name.
      const { Computed, remote, calls } = defineComputedKey(
        "test/durable/find-no-record",
        false,
      );
      remote.set("app/a", { name: "app", description: "old" });
      const runtime = createRuntime(
        [
          new Computed("api", {
            config: { name: "app", description: "new" } as any,
          }),
        ],
        "find-no-record",
      );

      await runtime.run("deploy-1");

      expect(calls).toEqual(['update:app/a:{"description":"new"}']);
      expect([...remote.keys()]).toEqual(["app/a"]);
      expect(await runtime.state.get("api")).toMatchObject({
        lastOperation: "update",
        output: { url: "app/a" },
      });
      runtime.close();
    });

    it("is taken over through find before a create from a creating record makes it again", async () => {
      const { Computed, remote, calls } = defineComputedKey(
        "test/durable/takeover-assigned-key",
        false,
      );
      const runtime = createRuntime(
        [new Computed("api", { config: { name: "app" } as any })],
        "takeover-assigned-key",
        { failSettle: 1 },
      );

      await expect(runtime.run("deploy-1")).rejects.toMatchObject({
        name: "InfrastructureError",
      });
      await runtime.abandon("deploy-1");
      await runtime.run("deploy-2");

      expect(calls).toEqual(["create:app"]);
      expect(remote.size).toBe(1);
      expect(await runtime.state.get("api")).toMatchObject({
        lastOperation: "create",
        output: { url: "app/0" },
      });
      runtime.close();
    });
  });

  it("records what the read observed for a create that its lookup settled, and updates the rest in the same deploy", async () => {
    const { Computed, remote, calls, control } = defineComputedKey(
      "test/durable/lookup-takeover",
      false,
    );
    control.dropDescription = true;
    const runtime = createRuntime(
      [
        new Computed("rule", {
          config: { name: "app", description: "wanted" } as any,
        }),
      ],
      "lookup-takeover",
      { failSettle: 1 },
    );

    await expect(runtime.run("deploy-1")).rejects.toMatchObject({
      name: "InfrastructureError",
    });
    await runtime.run("deploy-1");

    expect(calls).toEqual([
      "create:app",
      'update:app/0:{"description":"wanted"}',
    ]);
    expect(remote.get("app/0")).toMatchObject({ description: "wanted" });
    expect(await runtime.state.get("rule")).toMatchObject({
      lastOperation: "update",
      params: { name: "app", description: "wanted" },
    });
    runtime.close();
  });

  it("takes over a resource that exists after an unknown outcome whose lookup missed it", async () => {
    let made = false;
    const create = vi.fn(async () => {
      if (made) throw new ResourceAlreadyExistsError("app already exists");
      made = true;
      throw new ResourceCreationUnknownError("socket timed out");
    });
    // The lookup runs before the resource is visible to reads.
    const read = vi
      .fn()
      .mockRejectedValueOnce(new ResourceNotFoundError("not found"))
      .mockResolvedValue({ name: "app" });
    const TestResource = resource({
      type: "test/durable/effect-already-exists",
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
      .defineOperations({ create, read, delete: async () => undefined });
    const runtime = createRuntime(
      [new TestResource("eventual", { config: { name: "app" } as any })],
      "effect-already-exists",
    );

    await expect(runtime.run("eventual-execution")).resolves.toMatchObject({
      status: "suspended",
    });
    runtime.advance(1_000);
    await runtime.run("eventual-execution");

    expect(create).toHaveBeenCalledTimes(2);
    expect(await runtime.state.get("eventual")).toMatchObject({
      lastOperation: "create",
      output: { name: "app" },
    });
    runtime.close();
  });

  it("fails the takeover of a resource whose class has no read", async () => {
    const TestResource = resource({
      type: "test/durable/takeover-no-read",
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
        create: async () => {
          throw new ResourceAlreadyExistsError("app already exists");
        },
        delete: async () => undefined,
      });
    const runtime = createRuntime(
      [new TestResource("no-read", { config: { name: "app" } as any })],
      "takeover-no-read",
    );

    await expect(runtime.run("deploy-1")).rejects.toThrow(
      "Cannot take over no-read: test/durable/takeover-no-read has no read " +
        "operation, so its params cannot be compared with config. Delete " +
        "the existing resource and deploy again.",
    );
    // The provider refused the create, so no creating record is left.
    expect(await runtime.state.get("no-read")).toBeUndefined();
    runtime.close();
  });

  it("leaves no creating record when the lookup of a create finds a resource whose class has no read", async () => {
    let made = false;
    const TestResource = resource({
      type: "test/durable/lookup-no-read",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        remoteId: {
          value: v.string(),
          presence: "required",
          propertyType: "computed",
          primaryKey: true,
        },
      } as any)
      .defineOperations({
        create: (async () => {
          made = true;
          return { remoteId: "remote-1" };
        }) as any,
        find: (async () => {
          if (made) return { remoteId: "remote-1" };
          throw new ResourceNotFoundError("nothing found");
        }) as any,
        delete: async () => undefined,
      });
    const runtime = createRuntime(
      [new TestResource("no-read")],
      "lookup-no-read",
      { failSettle: 1 },
    );

    await expect(runtime.run("deploy-1")).rejects.toMatchObject({
      name: "InfrastructureError",
    });
    expect(await runtime.state.get("no-read")).toMatchObject({
      lastOperation: "creating",
    });
    await expect(runtime.run("deploy-1")).rejects.toThrow(
      "Cannot take over no-read",
    );

    expect(await runtime.state.get("no-read")).toBeUndefined();
    runtime.close();
  });

  it("takes over a recorded resource whose drift read reported it gone", async () => {
    const { Named, calls, control } = defineNamed(
      "test/durable/takeover-drift-recreate",
    );
    const runtime = createRuntime(
      [new Named("route", { config: { name: "app", path: "/" } as any })],
      "takeover-drift-recreate",
      { driftDetection: true },
    );

    await runtime.run("deploy-1");
    control.hiddenReads = 1;
    await runtime.run("deploy-2");

    expect(calls).toEqual(["create:app", "create:app"]);
    expect(await runtime.state.get("route")).toMatchObject({
      lastOperation: "create",
      params: { name: "app", path: "/" },
    });
    runtime.close();
  });

  it("clears the creating record when create fails", async () => {
    const TestResource = resource({
      type: "test/durable/create-fails",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => {
          throw new Error("access denied");
        },
        delete: async () => undefined,
      });
    const runtime = createRuntime([new TestResource("denied")], "create-fails");

    await expect(runtime.run("deploy-1")).rejects.toThrow("access denied");
    expect(await runtime.state.get("denied")).toBeUndefined();
    runtime.close();
  });

  it("writes back a recorded resource whose drift read reported it gone when its create fails", async () => {
    const { Named, calls, control } = defineNamed(
      "test/durable/drift-recreate-fails",
    );
    const runtime = createRuntime(
      [new Named("role", { config: { name: "app", path: "/" } as any })],
      "drift-recreate-fails",
      { driftDetection: true },
    );

    await runtime.run("deploy-1");
    control.hiddenReads = 1;
    control.failCreate = new Error("access denied");
    await expect(runtime.run("deploy-2")).rejects.toThrow("access denied");

    expect(calls).toEqual(["create:app", "create:app"]);
    expect(await runtime.state.get("role")).toMatchObject({
      lastOperation: "create",
      output: { name: "app", path: "/" },
    });
    runtime.close();
  });

  it("writes back a creating record that an earlier execution left when create fails", async () => {
    const { Named, remote, calls, control } = defineNamed(
      "test/durable/creating-kept",
    );
    const runtime = createRuntime(
      [new Named("role", { config: { name: "app", path: "/" } as any })],
      "creating-kept",
      { failSettle: 1 },
    );

    await expect(runtime.run("deploy-1")).rejects.toMatchObject({
      name: "InfrastructureError",
    });
    remote.clear();
    const left = (await runtime.state.get("role"))!;
    await runtime.abandon("deploy-1");
    control.failCreate = new Error("access denied");
    await expect(runtime.run("deploy-2")).rejects.toThrow("access denied");

    expect(calls).toEqual(["create:app", "create:app"]);
    // deploy-2 wrote its own creating record, and then wrote this one back.
    expect(await runtime.state.get("role")).toEqual({
      ...left,
      version: left.version + 2,
    });
    runtime.close();
  });

  it("reconciles the resource an abandoned create made before changing its key", async () => {
    const { Named, remote, calls } = defineNamed(
      "test/durable/creating-renamed",
    );
    const resources: BaseResource[] = [
      new Named("role", { config: { name: "app", path: "/" } as any }),
    ];
    const runtime = createRuntime(resources, "creating-renamed", {
      failSettle: 1,
    });

    await expect(runtime.run("deploy-1")).rejects.toMatchObject({
      name: "InfrastructureError",
    });
    await runtime.abandon("deploy-1");
    resources[0] = new Named("role", {
      config: { name: "app-2", path: "/" } as any,
    });
    await runtime.run("deploy-2");

    expect(calls).toEqual(["create:app", "delete:app", "create:app-2"]);
    expect([...remote.keys()]).toEqual(["app-2"]);
    expect(await runtime.state.get("role")).toMatchObject({
      lastOperation: "create",
      output: { name: "app-2" },
    });
    runtime.close();
  });

  it("deletes the resource of an orphaned creating record by the key in the record", async () => {
    const { Named, remote, calls } = defineNamed(
      "test/durable/creating-orphan",
    );
    const resources: BaseResource[] = [
      new Named("role", { config: { name: "app", path: "/" } as any }),
    ];
    const runtime = createRuntime(resources, "creating-orphan", {
      failSettle: 1,
      registry: createResourceRegistry([Named]),
    });

    await expect(runtime.run("deploy-1")).rejects.toMatchObject({
      name: "InfrastructureError",
    });

    await runtime.abandon("deploy-1");
    resources.length = 0;
    await runtime.run("deploy-2");

    expect(calls).toEqual(["create:app", "delete:app"]);
    expect(remote.size).toBe(0);
    expect(await runtime.state.get("role")).toBeUndefined();
    runtime.close();
  });

  it("destroys the resource of a creating record by the key in the record", async () => {
    const { Named, remote, calls } = defineNamed(
      "test/durable/creating-destroy",
    );
    const runtime = createRuntime(
      [new Named("statement", { config: { name: "app", path: "/" } as any })],
      "creating-destroy",
      { failSettle: 1 },
    );

    await expect(runtime.run("deploy-1")).rejects.toMatchObject({
      name: "InfrastructureError",
    });
    await runtime.abandon("deploy-1");
    await runtime.destroy("destroy-1");

    expect(calls).toEqual(["create:app", "delete:app"]);
    expect(remote.size).toBe(0);
    expect(await runtime.state.get("statement")).toBeUndefined();
    runtime.close();
  });

  it("deletes the resource of an orphaned creating record by the key that find returns", async () => {
    const { Computed, remote, calls } = defineComputedKey(
      "test/durable/creating-orphan-find",
      false,
    );
    const resources: BaseResource[] = [
      new Computed("api", { config: { name: "app" } as any }),
    ];
    const runtime = createRuntime(resources, "creating-orphan-find", {
      failSettle: 1,
      registry: createResourceRegistry([Computed]),
    });

    await expect(runtime.run("deploy-1")).rejects.toMatchObject({
      name: "InfrastructureError",
    });
    await runtime.abandon("deploy-1");
    resources.length = 0;
    await runtime.run("deploy-2");

    expect(calls).toEqual(["create:app", "delete:app/0"]);
    expect(remote.size).toBe(0);
    expect(await runtime.state.get("api")).toBeUndefined();
    runtime.close();
  });

  it("removes an orphaned creating record without a delete when find finds no resource", async () => {
    const { Computed, remote, calls } = defineComputedKey(
      "test/durable/creating-orphan-unfound",
      false,
    );
    const resources: BaseResource[] = [
      new Computed("api", { config: { name: "app" } as any }),
    ];
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(resources, "creating-orphan-unfound", {
      failSettle: 1,
      registry: createResourceRegistry([Computed]),
      emit: (event) => void events.push(event),
    });

    await expect(runtime.run("deploy-1")).rejects.toMatchObject({
      name: "InfrastructureError",
    });
    remote.clear();
    await runtime.abandon("deploy-1");
    resources.length = 0;
    await runtime.run("deploy-2");

    expect(calls).toEqual(["create:app"]);
    expect(events).toContainEqual(
      expect.objectContaining({
        operation: "delete",
        status: "skip",
        reason: "not-created",
      }),
    );
    expect(await runtime.state.get("api")).toBeUndefined();
    runtime.close();
  });

  it("removes an orphaned creating record whose key the provider assigns, without a delete, when its class has no find", async () => {
    const { Assigned, calls } = defineAssigned(
      "test/durable/creating-assigned-key",
    );
    const resources: BaseResource[] = [new Assigned("api")];
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(resources, "creating-assigned-key", {
      failSettle: 1,
      registry: createResourceRegistry([Assigned]),
      emit: (event) => void events.push(event),
    });

    await expect(runtime.run("deploy-1")).rejects.toMatchObject({
      name: "InfrastructureError",
    });
    expect(await runtime.state.get("api")).toMatchObject({
      lastOperation: "creating",
      output: {},
    });

    await runtime.abandon("deploy-1");
    resources.length = 0;
    await runtime.run("deploy-2");

    expect(calls).toEqual(["create"]);
    expect(events).toContainEqual(
      expect.objectContaining({
        operation: "delete",
        status: "skip",
        reason: "key-unknown",
      }),
    );
    expect(await runtime.state.get("api")).toBeUndefined();
    runtime.close();
  });

  it("deletes an orphan whose record lacks a key field, instead of skipping it, when the record is not a creating record", async () => {
    const deleteSpy = vi.fn(async (key: any) => {
      if (key.remoteId === undefined) throw new Error("remoteId is required");
    });
    const Assigned = resource({
      type: "test/durable/record-without-key",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        remoteId: {
          value: v.string(),
          presence: "required",
          propertyType: "computed",
          primaryKey: true,
        },
      } as any)
      .defineOperations({
        create: async () => undefined,
        delete: deleteSpy,
      });
    const resources: BaseResource[] = [new Assigned("api")];
    const runtime = createRuntime(resources, "record-without-key", {
      registry: createResourceRegistry([Assigned]),
    });

    // Create records the resource before it fails on the missing output.
    await expect(runtime.run("deploy-1")).rejects.toThrow();
    expect(await runtime.state.get("api")).toMatchObject({
      lastOperation: "create",
      output: {},
    });

    resources.length = 0;
    await expect(runtime.run("deploy-2")).rejects.toThrow(
      "remoteId is required",
    );
    expect(deleteSpy).toHaveBeenCalled();
    expect(await runtime.state.get("api")).toBeDefined();
    runtime.close();
  });
});
