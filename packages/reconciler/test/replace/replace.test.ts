import * as v from "valibot";
import { resource, type ResourceType } from "../helpers/resources";
import { describe, expect, it } from "vitest";
import type { ReconcilerEvent } from "../../src/events";
import { createRuntime } from "../helpers/deployment-runtime";

describe("replacement", () => {
  /** A role-like resource whose path cannot change after creation. */
  function defineReplaceable(
    type: ResourceType,
    calls: string[],
    opts: { update?: boolean; read?: () => Promise<object> } = {},
  ) {
    return (
      resource({ type, deletes: false, provider: "test" })
        // Cast: a resource declared without API types constrains every schema
        // key to be a key of an `any` API schema, which no named key satisfies.
        .defineSchema({
          name: {
            presence: "required",
            propertyType: "param",
            value: v.string(),
          },
          path: {
            value: v.string(),
            presence: "required",
            propertyType: "param",
            immutable: true,
          },
        } as any)
        .defineOperations({
          create: async (params: any) => {
            calls.push(`create:${params.path}`);
          },
          ...(opts.read ? { read: opts.read as any } : {}),
          ...(opts.update === false
            ? {}
            : {
                update: async () => {
                  calls.push("update");
                },
              }),
          delete: async (key: any, state: any) => {
            calls.push(`delete:${state.path}`);
          },
        })
    );
  }

  it("deletes and then creates a resource whose immutable param changed, under a new record", async () => {
    const calls: string[] = [];
    const Role = defineReplaceable("test/durable/replace", calls);
    const resources = [
      new Role("role", { config: { name: "app", path: "/" } as any }),
    ];
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(resources, "replace", {
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    const original = await runtime.state.snapshot("role");
    resources[0] = new Role("role", {
      config: { name: "app", path: "/service/" } as any,
    });
    await runtime.run("deploy-2");

    expect(calls).toEqual(["create:/", "delete:/", "create:/service/"]);
    const current = await runtime.state.snapshot("role");
    expect(current.state!.params).toEqual({ name: "app", path: "/service/" });
    expect(current.instanceId).not.toBe(original.instanceId);
    expect(
      events.filter(
        (event) =>
          event.event === "reconciler.deploy.decision" &&
          event.decision === "replace",
      ),
    ).toEqual([
      expect.objectContaining({
        resourceId: "role",
        replaceFields: [{ name: "path", known: true }],
      }),
    ]);
    runtime.close();
  });

  it("replaces a resource with no update rather than skipping the change", async () => {
    const calls: string[] = [];
    const Attachment = defineReplaceable("test/durable/no-update", calls, {
      update: false,
    });
    const resources = [
      new Attachment("attachment", {
        config: { name: "a", path: "/" } as any,
      }),
    ];
    const runtime = createRuntime(resources, "no-update");

    await runtime.run("deploy-1");
    resources[0] = new Attachment("attachment", {
      config: { name: "b", path: "/" } as any,
    });
    await runtime.run("deploy-2");
    await runtime.run("deploy-3");

    // The third deploy finds the change applied and does nothing.
    expect(calls).toEqual(["create:/", "delete:/", "create:/"]);
    expect(await runtime.state.get("attachment")).toMatchObject({
      params: { name: "b", path: "/" },
    });
    runtime.close();
  });

  it.each([
    [
      "the remote delete",
      "notation:deploy:role:replace:delete:delete:remote:attempt:0",
    ],
    ["the state record's removal", "state:delete:role"],
  ])(
    "resumes a replacement after a crash following %s",
    async (_, crashAfterStep) => {
      const calls: string[] = [];
      const Role = defineReplaceable("test/durable/replace-resume", calls);
      const resources = [
        new Role("role", { config: { name: "app", path: "/" } as any }),
      ];
      const runtime = createRuntime(resources, "replace-resume", {
        crashAfterStep,
      });

      await runtime.run("deploy-1");
      resources[0] = new Role("role", {
        config: { name: "app", path: "/service/" } as any,
      });
      await expect(runtime.run("deploy-2")).rejects.toThrow(
        "simulated process crash",
      );
      expect(calls).toEqual(["create:/", "delete:/"]);

      await runtime.run("deploy-2");
      expect(calls).toEqual(["create:/", "delete:/", "create:/service/"]);
      expect(await runtime.state.get("role")).toMatchObject({
        params: { name: "app", path: "/service/" },
      });
      runtime.close();
    },
  );

  it("plans a create after a replacement whose create failed", async () => {
    const calls: string[] = [];
    let failCreate = false;
    const Role = resource({
      type: "test/durable/replace-failed",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        path: {
          presence: "required",
          propertyType: "param",
          immutable: true,
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          if (failCreate) throw new Error("create rejected");
          calls.push(`create:${params.path}`);
        },
        update: async () => undefined,
        delete: async (_key: any, state: any) => {
          calls.push(`delete:${state.path}`);
        },
      });
    const resources = [new Role("role", { config: { path: "/" } as any })];
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(resources, "replace-failed", {
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    resources[0] = new Role("role", {
      config: { path: "/service/" } as any,
    });
    failCreate = true;
    await expect(runtime.run("deploy-2")).rejects.toThrow("create rejected");
    expect(await runtime.state.get("role")).toBeUndefined();

    failCreate = false;
    events.length = 0;
    await runtime.run("deploy-3");
    expect(calls).toEqual(["create:/", "delete:/", "create:/service/"]);
    expect(
      events.find((event) => event.event === "reconciler.deploy.decision"),
    ).toMatchObject({ resourceId: "role", decision: "create" });
    runtime.close();
  });

  /** A key-value entry whose key can't change, and that replaces create-first. */
  function defineEntry(type: ResourceType, calls: string[], live: Set<string>) {
    return (
      resource({
        type,
        deletes: false,
        provider: "test",
        replaceCreatesFirst: true,
      })
        // Cast: as for defineReplaceable.
        .defineSchema({
          key: {
            presence: "required",
            propertyType: "param",
            primaryKey: true,
            immutable: true,
            value: v.string(),
          },
        } as any)
        .defineOperations({
          create: async (params: any) => {
            if (live.has(params.key)) {
              throw new Error(`${params.key} already exists`);
            }
            live.add(params.key);
            calls.push(`create:${params.key}`);
          },
          update: async () => undefined,
          delete: async (key: any) => {
            live.delete(key.key);
            calls.push(`delete:${key.key}`);
          },
        })
    );
  }

  it("creates the replacement before it deletes the old resource when the class sets replaceCreatesFirst", async () => {
    const calls: string[] = [];
    const live = new Set<string>();
    const Entry = defineEntry(
      "test/durable/replace-creates-first",
      calls,
      live,
    );
    const resources = [new Entry("entry", { config: { key: "a" } as any })];
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(resources, "replace-creates-first", {
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    resources[0] = new Entry("entry", { config: { key: "b" } as any });
    await runtime.run("deploy-2");

    expect(calls).toEqual(["create:a", "create:b", "delete:a"]);
    expect(live).toEqual(new Set(["b"]));
    expect(await runtime.state.get("entry")).toMatchObject({
      params: { key: "b" },
    });
    expect(
      events.find(
        (event) =>
          event.event === "reconciler.deploy.decision" &&
          event.decision === "replace",
      ),
    ).toMatchObject({ resourceId: "entry", replaceOrder: "create-first" });
    runtime.close();
  });

  it("keeps the old resource when the create of a replaceCreatesFirst replace fails", async () => {
    const calls: string[] = [];
    const live = new Set<string>();
    const Entry = defineEntry(
      "test/durable/replace-creates-first-failed",
      calls,
      live,
    );
    const resources = [new Entry("entry", { config: { key: "a" } as any })];
    const runtime = createRuntime(resources, "replace-creates-first-failed");

    await runtime.run("deploy-1");
    live.add("taken");
    resources[0] = new Entry("entry", { config: { key: "taken" } as any });
    await expect(runtime.run("deploy-2")).rejects.toThrow(
      "taken already exists",
    );

    expect(calls).toEqual(["create:a"]);
    expect(live).toEqual(new Set(["a", "taken"]));
    expect(await runtime.state.get("entry")).toMatchObject({
      params: { key: "a" },
    });
    runtime.close();
  });

  it("emits dry-run for both halves of a replacement and changes nothing", async () => {
    const calls: string[] = [];
    const Role = defineReplaceable("test/durable/replace-dry-run", calls);
    const resources = [
      new Role("role", { config: { name: "app", path: "/" } as any }),
    ];
    const events: ReconcilerEvent[] = [];
    const options = {
      dryRun: false,
      emit: (event: ReconcilerEvent) => void events.push(event),
    };
    const runtime = createRuntime(resources, "replace-dry-run", options);

    await runtime.run("deploy-1");
    const before = await runtime.state.snapshot("role");
    resources[0] = new Role("role", {
      config: { name: "app", path: "/service/" } as any,
    });
    options.dryRun = true;
    events.length = 0;
    await runtime.run("dry-run");

    expect(calls).toEqual(["create:/"]);
    expect(await runtime.state.snapshot("role")).toEqual(before);
    expect(
      events
        .filter(
          (event) =>
            event.event === "reconciler.operation.lifecycle" &&
            event.status === "dry-run",
        )
        .map((event) => (event as { operation: string }).operation),
    ).toEqual(["delete", "create"]);
    runtime.close();
  });

  it("replaces a resource whose remote drifted in an immutable param", async () => {
    const calls: string[] = [];
    let remote = { name: "app", path: "/" };
    const Role = defineReplaceable("test/durable/drift-replace", calls, {
      read: async () => remote,
    });
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(
      [new Role("role", { config: { name: "app", path: "/" } as any })],
      "drift-replace",
      { driftDetection: true, emit: (event) => void events.push(event) },
    );

    await runtime.run("deploy-1");
    remote = { name: "app", path: "/drifted/" };
    events.length = 0;
    await runtime.run("deploy-2");

    expect(calls).toEqual(["create:/", "delete:/", "create:/"]);
    expect(
      events.find((event) => event.event === "reconciler.deploy.decision"),
    ).toMatchObject({
      decision: "drift-replace",
      replaceFields: [{ name: "path", known: true }],
    });
    runtime.close();
  });
});
