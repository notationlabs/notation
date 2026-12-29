import * as v from "valibot";
import {
  resource,
  SchemaStructureError,
  ValueValidationError,
  type BaseResource,
} from "../helpers/resources";
import { describe, expect, it, vi } from "vitest";
import type { ReconcilerEvent } from "../../src/events";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/deployment-runtime";

describe("value validation at deploy", () => {
  type RoleApi = {
    Key: { name: string };
    CreateParams: { name: string; boundary?: string };
    UpdateParams: { boundary?: string };
    ReadResult: { arn: string };
  };
  type FnApi = {
    Key: { name: string };
    CreateParams: { name: string; memory: number; role: string };
    UpdateParams: { memory: number; role: string };
    ReadResult: {};
  };

  function defineRole(
    operations: {
      create?: () => Promise<any>;
      read?: () => Promise<any>;
      update?: () => Promise<void>;
    } = {},
  ) {
    return resource<RoleApi>({
      type: "test/durable/validated-role",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          value: v.string(),
          primaryKey: true,
          immutable: true,
        },
        boundary: {
          propertyType: "param",
          presence: "optional",
          value: v.string(),
          immutable: true,
        },
        arn: {
          propertyType: "computed",
          presence: "required",
          value: v.string(),
        },
      })
      .defineOperations({
        create: operations.create ?? (async () => undefined),
        read: operations.read,
        update: operations.update ?? (async () => undefined),
        delete: async () => undefined,
      });
  }

  function defineFn(
    create: () => Promise<void>,
    memory: () => number,
    roleValue: v.GenericSchema<string> = v.string(),
    update?: () => Promise<void>,
  ) {
    return resource<FnApi>({
      type: "test/durable/validated-fn",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          value: v.string(),
          primaryKey: true,
          immutable: true,
        },
        memory: {
          propertyType: "param",
          presence: "required",
          value: v.pipe(v.number(), v.integer()),
        },
        role: {
          propertyType: "param",
          presence: "required",
          value: roleValue,
        },
      })
      .defineOperations({
        create,
        ...(update ? { update } : {}),
        delete: async () => undefined,
      })
      .requireDependencies<{ role: BaseResource }>()
      .deriveParams(() => ({ memory: memory() }));
  }

  function defineUpdatableFn(
    read: () => Record<string, unknown>,
    update: (key: any, patch: any) => Promise<void>,
    { immutableArn = false } = {},
  ) {
    return resource<{
      Key: { name: string };
      CreateParams: { name: string; memory: number };
      UpdateParams: { memory: number };
      ReadResult: { arn: string };
    }>({
      type: "test/durable/validated-updated",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          value: v.string(),
          primaryKey: true,
          immutable: true,
        },
        memory: {
          propertyType: "param",
          presence: "required",
          value: v.number(),
        },
        arn: {
          propertyType: "computed",
          presence: "required",
          value: v.string(),
          ...(immutableArn ? { immutable: true as const } : {}),
        },
      })
      .defineOperations({
        create: async () => undefined,
        read: async () => read() as any,
        update,
        delete: async () => undefined,
      });
  }

  it("checks every known value before the first change", async () => {
    const createRole = vi.fn(async () => ({ arn: "arn:role" }));
    const createFn = vi.fn(async () => undefined);
    const Role = defineRole({ create: createRole });
    const Fn = defineFn(createFn, () => Number(undefined));
    const role = new Role("role", { config: { name: "role" } });
    const fn = new Fn("fn", {
      config: { name: "fn", role: role.outputRef("arn") },
      dependencies: { role },
    });
    const runtime = createRuntime([role, fn], "validate-known");

    const error = await runtime.run("validate-known-execution").catch((e) => e);

    expect(ValueValidationError.is(error)).toBe(true);
    expect(error).toMatchObject({
      resourceId: "fn",
      field: "memory",
      point: "deploy",
    });
    expect(createRole).not.toHaveBeenCalled();
    expect(await runtime.state.values()).toHaveLength(0);
    runtime.close();
  });

  it("checks values from outputs in state before the first change", async () => {
    let strict = false;
    const createRole = vi.fn(async () => ({ arn: "arn:role" }));
    const Role = defineRole({ create: createRole });
    const Fn = resource<FnApi>({
      type: "test/durable/validated-fn",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          value: v.string(),
          primaryKey: true,
          immutable: true,
        },
        memory: {
          propertyType: "param",
          presence: "required",
          value: v.pipe(v.number(), v.integer()),
        },
        role: {
          propertyType: "param",
          presence: "required",
          value: v.string(),
        },
      })
      .defineOperations({
        create: async () => undefined,
        delete: async () => undefined,
      })
      .requireDependencies<{ role: BaseResource }>()
      .deriveParams(({ deps }) => {
        const { arn } = deps.role.output as { arn?: string };
        return { memory: strict && arn === "arn:role" ? 1.5 : 128 };
      });
    const resources: BaseResource[] = [];
    const runtime = createRuntime(resources, "validate-state-outputs");
    const declare = (boundary?: string) => {
      const role = new Role("role", { config: { name: "role", boundary } });
      const fn = new Fn("fn", {
        config: { name: "fn", role: role.outputRef("arn") },
        dependencies: { role },
      });
      resources.splice(0, resources.length, role, fn);
    };
    declare();
    await runtime.run("validate-state-outputs-1");

    strict = true;
    declare("arn:boundary");
    const error = await runtime.run("validate-state-outputs-2").catch((e) => e);

    expect(error).toMatchObject({
      name: "ValueValidationError",
      resourceId: "fn",
      field: "memory",
      point: "deploy",
    });
    expect(createRole).toHaveBeenCalledOnce();
    expect(await runtime.state.get("role")).toMatchObject({
      params: { name: "role" },
    });
    runtime.close();
  });

  it("checks a value from another resource's output just before its operation", async () => {
    const createFn = vi.fn(async () => undefined);
    const Role = defineRole({ create: async () => ({ arn: "role-arn" }) });
    const Fn = defineFn(
      createFn,
      () => 128,
      v.pipe(v.string(), v.startsWith("arn:")),
    );
    const role = new Role("role", { config: { name: "role" } });
    const fn = new Fn("fn", {
      config: { name: "fn", role: role.outputRef("arn") },
      dependencies: { role },
    });
    const runtime = createRuntime([role, fn], "validate-output");

    const error = await runtime
      .run("validate-output-execution")
      .catch((e) => e);

    expect(error).toMatchObject({
      name: "ValueValidationError",
      resourceId: "fn",
      field: "role",
      point: "deploy",
    });
    expect(createFn).not.toHaveBeenCalled();
    expect(await runtime.state.get("role")).toMatchObject({
      output: { arn: "role-arn" },
    });
    expect(await runtime.state.get("fn")).toBeUndefined();
    runtime.close();
  });

  it("warns on a malformed read, and updates the field to the params", async () => {
    let remote: Record<string, unknown> = {};
    const update = vi.fn(async (_key: unknown, patch: { memory?: number }) => {
      remote = { ...remote, ...patch };
    });
    const Fn = defineUpdatableFn(() => remote, update);
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(
      [new Fn("fn", { config: { name: "fn", memory: 128 } })],
      "validate-read",
      { driftDetection: true, emit: (event) => void events.push(event) },
    );
    remote = { name: "fn", memory: 128, arn: "arn:fn" };
    await runtime.run("validate-read-1");

    remote = { ...remote, memory: "128" };
    events.length = 0;
    await runtime.run("validate-read-2");

    expect(events).toContainEqual({
      level: "warn",
      at: expect.any(String),
      event: "reconciler.read.invalid-value",
      resourceId: "fn",
      resourceType: Fn.type,
      field: "memory",
      issues: [expect.stringMatching(/^Invalid type/)],
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        event: "reconciler.deploy.decision",
        resourceId: "fn",
        decision: "drift-update",
      }),
    );
    expect(update).toHaveBeenCalledOnce();
    expect(await runtime.state.get("fn")).toMatchObject({
      lastOperation: "update",
      output: { memory: 128, arn: "arn:fn" },
    });
    runtime.close();
  });

  it("records the resource, with a warning, when the read after create is malformed", async () => {
    const create = vi.fn(async () => ({ arn: "arn:role" }));
    const Role = defineRole({
      create,
      read: async () => ({ name: "role", boundary: 7, arn: "arn:role" }),
    });
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(
      [new Role("role", { config: { name: "role" } })],
      "validate-create-read",
      { emit: (event) => void events.push(event) },
    );

    await runtime.run("validate-create-read-1");

    expect(events).toContainEqual(
      expect.objectContaining({
        at: expect.any(String),
        event: "reconciler.read.invalid-value",
        resourceId: "role",
        field: "boundary",
      }),
    );
    expect(create).toHaveBeenCalledOnce();
    expect(await runtime.state.get("role")).toMatchObject({
      lastOperation: "create",
      params: { name: "role" },
      output: { name: "role", boundary: 7, arn: "arn:role" },
    });
    runtime.close();
  });

  it("records the update, with a warning, when the read after update is malformed", async () => {
    let remote: Record<string, unknown> = {};
    const update = vi.fn(async () => undefined);
    const Fn = defineUpdatableFn(() => remote, update);
    const resources: BaseResource[] = [
      new Fn("fn", { config: { name: "fn", memory: 128 } }),
    ];
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(resources, "validate-update-read", {
      emit: (event) => void events.push(event),
    });
    remote = { name: "fn", memory: 128, arn: "arn:fn" };
    await runtime.run("validate-update-read-1");

    resources[0] = new Fn("fn", { config: { name: "fn", memory: 256 } });
    remote = { name: "fn", memory: "256", arn: "arn:fn" };
    events.length = 0;
    await runtime.run("validate-update-read-2");

    expect(events).toContainEqual(
      expect.objectContaining({
        at: expect.any(String),
        event: "reconciler.read.invalid-value",
        resourceId: "fn",
        field: "memory",
      }),
    );
    expect(update).toHaveBeenCalledOnce();
    expect(await runtime.state.get("fn")).toMatchObject({
      lastOperation: "update",
      params: { memory: 256 },
      output: { memory: "256", arn: "arn:fn" },
    });
    runtime.close();
  });

  it("records the update, then fails, when the update changes an immutable output", async () => {
    let remote: Record<string, unknown> = {};
    const update = vi.fn(async () => undefined);
    const Fn = defineUpdatableFn(() => remote, update, { immutableArn: true });
    const resources: BaseResource[] = [
      new Fn("fn", { config: { name: "fn", memory: 128 } }),
    ];
    const runtime = createRuntime(resources, "immutable-output");
    remote = { name: "fn", memory: 128, arn: "arn:fn" };
    await runtime.run("immutable-output-1");

    resources[0] = new Fn("fn", { config: { name: "fn", memory: 256 } });
    remote = { name: "fn", memory: 256, arn: "arn:fn:2" };
    const error = await runtime.run("immutable-output-2").catch((e) => e);

    expect(SchemaStructureError.is(error)).toBe(true);
    expect(error.fields).toEqual(["arn"]);
    expect(update).toHaveBeenCalledOnce();
    expect(await runtime.state.get("fn")).toMatchObject({
      lastOperation: "update",
      params: { memory: 256 },
      output: { memory: 256, arn: "arn:fn:2" },
    });
    runtime.close();
  });

  // The remote was created again outside notation, under the same name, so
  // its immutable output differs from the record before the update.
  it("compares a drift update's immutable outputs with what the drift read found", async () => {
    let remote: Record<string, unknown> = {};
    const update = vi.fn(async () => undefined);
    const Fn = defineUpdatableFn(() => remote, update, { immutableArn: true });
    const resources: BaseResource[] = [
      new Fn("fn", { config: { name: "fn", memory: 128 } }),
    ];
    const runtime = createRuntime(resources, "drift-immutable-output", {
      driftDetection: true,
    });
    remote = { name: "fn", memory: 128, arn: "arn:fn" };
    await runtime.run("drift-immutable-output-1");

    remote = { name: "fn", memory: 512, arn: "arn:fn:2" };
    await runtime.run("drift-immutable-output-2");

    expect(update).toHaveBeenCalledOnce();
    expect(await runtime.state.get("fn")).toMatchObject({
      lastOperation: "update",
      output: { arn: "arn:fn:2" },
    });
    runtime.close();
  });

  it("records the resource, then fails, when create returns a param", async () => {
    const Role = defineRole({
      create: async () => ({ name: "role", arn: "arn:role" }) as any,
    });
    const runtime = createRuntime(
      [new Role("role", { config: { name: "role" } })],
      "validate-create-result",
    );

    const error = await runtime.run("validate-create-result-1").catch((e) => e);

    expect(SchemaStructureError.is(error)).toBe(true);
    expect(error.message).toMatch(
      /create returned fields that are not computed in its schema: name$/,
    );
    expect(await runtime.state.get("role")).toMatchObject({
      output: { arn: "arn:role" },
    });
    runtime.close();
  });

  it("records the resource, then fails, when a create result value is invalid", async () => {
    const Role = defineRole({ create: async () => ({ arn: 42 }) as any });
    const runtime = createRuntime(
      [new Role("role", { config: { name: "role" } })],
      "validate-create-value",
    );

    const error = await runtime.run("validate-create-value-1").catch((e) => e);

    expect(error).toMatchObject({
      name: "ValueValidationError",
      resourceId: "role",
      field: "arn",
      point: "create",
    });
    expect(error.message).toMatch(
      /^The create of role \(test\/durable\/validated-role\) returned an invalid arn/,
    );
    expect(await runtime.state.get("role")).toMatchObject({
      lastOperation: "create",
      output: { arn: 42 },
    });
    runtime.close();
  });

  it("checks a computed key from create before the read uses it", async () => {
    const read = vi.fn(async (key: { id: unknown }) => {
      if (typeof key.id !== "string") throw new Error("malformed key");
      return { id: key.id };
    });
    const Queue = resource<{
      Key: { id: string };
      CreateParams: { name: string };
      UpdateParams: {};
      ReadResult: {};
    }>({
      type: "test/durable/validated-queue",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        id: {
          propertyType: "computed",
          presence: "required",
          value: v.string(),
          primaryKey: true,
        },
        name: {
          propertyType: "param",
          presence: "required",
          value: v.string(),
          immutable: true,
        },
      })
      .defineOperations({
        create: async () => ({ id: 42 }) as any,
        read,
        delete: async () => undefined,
      });
    const runtime = createRuntime(
      [new Queue("queue", { config: { name: "queue" } })],
      "validate-create-key",
    );

    const error = await runtime.run("validate-create-key-1").catch((e) => e);

    expect(error).toMatchObject({
      name: "ValueValidationError",
      field: "id",
      point: "create",
    });
    expect(read).not.toHaveBeenCalled();
    expect(await runtime.state.get("queue")).toMatchObject({
      lastOperation: "create",
      output: { id: 42 },
    });
    runtime.close();
  });

  it("records the resource, then fails, when a required output is missing", async () => {
    const Role = defineRole();
    const runtime = createRuntime(
      [new Role("role", { config: { name: "role" } })],
      "validate-outputs",
    );

    const error = await runtime.run("validate-outputs-1").catch((e) => e);

    expect(error).toMatchObject({
      name: "SchemaStructureError",
      fields: ["arn"],
    });
    expect(await runtime.state.get("role")).toMatchObject({ id: "role" });
    runtime.close();
  });

  it("reads a recorded resource again when a required output is missing", async () => {
    let arn: string | undefined;
    const Role = defineRole({ read: async () => ({ arn }) });
    const runtime = createRuntime(
      [new Role("role", { config: { name: "role" } })],
      "recover-outputs",
    );
    await runtime.run("recover-outputs-1").catch(() => {});

    const error = await runtime.run("recover-outputs-2").catch((e) => e);
    expect(error).toMatchObject({
      name: "SchemaStructureError",
      fields: ["arn"],
    });

    arn = "arn:role";
    await runtime.run("recover-outputs-3");
    expect(await runtime.state.get("role")).toMatchObject({
      output: { arn: "arn:role" },
    });
    runtime.close();
  });

  it("fills in a required output missing from state before a dependent uses it", async () => {
    let arn: string | undefined;
    const createFn = vi.fn(async () => undefined);
    const Role = defineRole({ read: async () => ({ arn }) });
    const Fn = defineFn(createFn, () => 128);
    const role = new Role("role", { config: { name: "role" } });
    const fn = new Fn("fn", {
      config: { name: "fn", role: role.outputRef("arn") },
      dependencies: { role },
    });
    const runtime = createRuntime([role, fn], "dependent-outputs");
    const error = await runtime.run("dependent-outputs-1").catch((e) => e);
    // The role fails, and the function, which needs it, is left as it is.
    expect(error).toMatchObject({
      name: "ResourcesFailedError",
      failed: [{ resourceId: "role", message: expect.stringContaining("arn") }],
      blocked: [{ resourceId: "fn", after: ["role"] }],
    });
    expect(await runtime.state.get("role")).toMatchObject({ id: "role" });
    expect(createFn).not.toHaveBeenCalled();

    arn = "arn:role";
    await runtime.run("dependent-outputs-2");

    expect(await runtime.state.get("fn")).toMatchObject({
      params: { name: "fn", memory: 128, role: "arn:role" },
    });
    runtime.close();
  });

  it("leaves a dependent unchanged once a missing output is filled in with the value it already has", async () => {
    // The role's type had no `arn` output when the first deploy ran.
    const OldRole = resource<{
      Key: { name: string };
      CreateParams: { name: string };
      UpdateParams: {};
      ReadResult: {};
    }>({
      type: "test/durable/validated-role",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          value: v.string(),
          primaryKey: true,
          immutable: true,
        },
      })
      .defineOperations({
        create: async () => undefined,
        delete: async () => undefined,
      });
    const createFn = vi.fn(async () => undefined);
    const updateFn = vi.fn(async () => undefined);
    const Fn = defineFn(createFn, () => 128, v.string(), updateFn);
    const oldRole = new OldRole("role", { config: { name: "role" } });
    const resources: BaseResource[] = [
      oldRole,
      new Fn("fn", {
        config: { name: "fn", role: "arn:role" },
        dependencies: { role: oldRole },
      }),
    ];
    const runtime = createRuntime(resources, "recovered-dependent");
    await runtime.run("recovered-dependent-1");
    expect((await runtime.state.get("role"))?.output).not.toHaveProperty("arn");

    const Role = defineRole({ read: async () => ({ arn: "arn:role" }) });
    const role = new Role("role", { config: { name: "role" } });
    resources.splice(
      0,
      2,
      role,
      new Fn("fn", {
        config: { name: "fn", role: role.outputRef("arn") },
        dependencies: { role },
      }),
    );
    await runtime.run("recovered-dependent-2");

    expect(await runtime.state.get("role")).toMatchObject({
      output: { arn: "arn:role" },
    });
    expect(createFn).toHaveBeenCalledOnce();
    expect(updateFn).not.toHaveBeenCalled();
    expect(await runtime.state.get("fn")).toMatchObject({
      lastOperation: "create",
      params: { name: "fn", memory: 128, role: "arn:role" },
    });
    runtime.close();
  });

  it("fails every deploy while a resource with no read lacks a required output", async () => {
    const Role = defineRole();
    const runtime = createRuntime(
      [new Role("role", { config: { name: "role" } })],
      "missing-outputs",
    );
    await runtime.run("missing-outputs-1").catch(() => {});

    const error = await runtime.run("missing-outputs-2").catch((e) => e);

    expect(error).toMatchObject({
      name: "SchemaStructureError",
      fields: ["arn"],
    });
    expect(error.message).toContain("The resource's type has no read");
    runtime.close();
  });

  it("replaces a resource with no read that lacks a required output, and records the output", async () => {
    let arn: string | undefined;
    const Role = defineRole({ create: async () => ({ arn }) });
    const resources: BaseResource[] = [
      new Role("role", { config: { name: "role" } }),
    ];
    const runtime = createRuntime(resources, "replace-missing-outputs");
    await runtime.run("replace-missing-outputs-1").catch(() => {});
    expect((await runtime.state.get("role"))?.output.arn).toBeUndefined();

    arn = "arn:role";
    resources.splice(
      0,
      1,
      new Role("role", { config: { name: "role", boundary: "b" } }),
    );
    await runtime.run("replace-missing-outputs-2");

    expect(await runtime.state.get("role")).toMatchObject({
      params: { name: "role", boundary: "b" },
      output: { arn: "arn:role" },
    });
    runtime.close();
  });

  it("replaces a resource with no read that lacks a required output when deploy deletes it before a replaced dependency", async () => {
    let policyArn: string | undefined;
    const Role = defineRole({ create: async () => ({ arn: "arn:role" }) });
    // Blocks the delete of its role, so deploy deletes it before it replaces
    // the role, and creates it again.
    const Policy = resource<{
      Key: { name: string };
      CreateParams: { name: string; role: string };
      UpdateParams: { role: string };
      ReadResult: { arn: string };
    }>({
      type: "test/durable/unread-policy",
      deletes: false,
      provider: "test",
      blocksDeleteOf: [Role.type],
    })
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          value: v.string(),
          primaryKey: true,
          immutable: true,
        },
        role: {
          propertyType: "param",
          presence: "required",
          value: v.string(),
        },
        arn: {
          propertyType: "computed",
          presence: "required",
          value: v.string(),
        },
      })
      .defineOperations({
        create: async () => ({ arn: policyArn }) as any,
        update: async () => undefined,
        delete: async () => undefined,
      });
    const resources: BaseResource[] = [];
    const declare = (boundary?: string) => {
      const role = new Role("role", { config: { name: "role", boundary } });
      const policy = new Policy("policy", {
        config: { name: "policy", role: role.outputRef("arn") },
      });
      resources.splice(0, resources.length, role, policy);
    };
    declare();
    const runtime = createRuntime(resources, "cascade-missing-outputs");
    await runtime.run("cascade-missing-outputs-1").catch(() => {});
    expect((await runtime.state.get("policy"))?.output.arn).toBeUndefined();

    policyArn = "arn:policy";
    declare("b");
    await runtime.run("cascade-missing-outputs-2");

    expect(await runtime.state.get("policy")).toMatchObject({
      output: { arn: "arn:policy" },
    });
    runtime.close();
  });

  // A type with no read, whose `target` param is immutable when `immutable`
  // is set.
  function defineUnreadAttachment(
    create: () => Promise<any>,
    update: () => Promise<void>,
    immutable = false,
  ) {
    return resource<{
      Key: { name: string };
      CreateParams: { name: string; target: string };
      UpdateParams: { target: string };
      ReadResult: { arn: string };
    }>({
      type: "test/durable/unread-attachment",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          value: v.string(),
          primaryKey: true,
          immutable: true,
        },
        target: {
          propertyType: "param",
          presence: "required",
          value: v.string(),
          ...(immutable ? { immutable: true as const } : {}),
        },
        arn: {
          propertyType: "computed",
          presence: "required",
          value: v.string(),
        },
      })
      .defineOperations({
        create,
        update,
        delete: async () => undefined,
      });
  }

  it("fails before the update of a resource with no read that lacks a required output", async () => {
    const updateFn = vi.fn(async () => undefined);
    const Attachment = defineUnreadAttachment(async () => undefined, updateFn);
    const resources: BaseResource[] = [
      new Attachment("attachment", {
        config: { name: "attachment", target: "a" },
      }),
    ];
    const runtime = createRuntime(resources, "update-missing-outputs");
    await runtime.run("update-missing-outputs-1").catch(() => {});
    expect((await runtime.state.get("attachment"))?.output.arn).toBeUndefined();

    resources.splice(
      0,
      1,
      new Attachment("attachment", {
        config: { name: "attachment", target: "b" },
      }),
    );
    const error = await runtime.run("update-missing-outputs-2").catch((e) => e);

    expect(error).toMatchObject({
      name: "SchemaStructureError",
      fields: ["arn"],
    });
    expect(error.message).toContain("The resource's type has no read");
    expect(updateFn).not.toHaveBeenCalled();
    runtime.close();
  });

  it("replaces a resource with no read that lacks a required output when an immutable param takes a replaced dependency's output", async () => {
    let roleArn = "arn:role-1";
    let attachmentArn: string | undefined;
    const Role = defineRole({ create: async () => ({ arn: roleArn }) });
    const Attachment = defineUnreadAttachment(
      async () => ({ arn: attachmentArn }),
      async () => undefined,
      true,
    );
    const resources: BaseResource[] = [];
    const declare = (boundary?: string) => {
      const role = new Role("role", { config: { name: "role", boundary } });
      const attachment = new Attachment("attachment", {
        config: { name: "attachment", target: role.outputRef("arn") },
      });
      resources.splice(0, resources.length, role, attachment);
    };
    declare();
    const runtime = createRuntime(resources, "dependent-missing-outputs");
    await runtime.run("dependent-missing-outputs-1").catch(() => {});
    expect((await runtime.state.get("attachment"))?.output.arn).toBeUndefined();

    roleArn = "arn:role-2";
    attachmentArn = "arn:attachment";
    declare("b");
    await runtime.run("dependent-missing-outputs-2");

    expect(await runtime.state.get("attachment")).toMatchObject({
      params: { name: "attachment", target: "arn:role-2" },
      output: { arn: "arn:attachment" },
    });
    runtime.close();
  });

  // Pins a partial apply on purpose. A check before any change would need
  // deploy's decision, which isn't known until deploy reaches the resource,
  // so it would fail deploys that succeed. See validateKnownParams in
  // durable/deploy.ts.
  it("fails at a resource with no read that lacks a required output, after it deploys the resources before it", async () => {
    const Role = defineRole({ create: async () => ({ arn: "arn:role" }) });
    const Attachment = defineUnreadAttachment(
      async () => undefined,
      async () => undefined,
    );
    const resources: BaseResource[] = [];
    const declare = (withOther: boolean) => {
      const role = new Role("role", { config: { name: "role" } });
      const attachment = new Attachment("attachment", {
        config: { name: "attachment", target: role.outputRef("arn") },
      });
      const other = new Role("other", { config: { name: "other" } });
      resources.splice(
        0,
        resources.length,
        ...(withOther ? [role, attachment, other] : [role, attachment]),
      );
    };
    declare(false);
    const runtime = createRuntime(resources, "partial-missing-outputs");
    await runtime.run("partial-missing-outputs-1").catch(() => {});
    expect((await runtime.state.get("attachment"))?.output.arn).toBeUndefined();

    declare(true);
    const error = await runtime
      .run("partial-missing-outputs-2")
      .catch((e) => e);

    expect(error).toMatchObject({
      name: "SchemaStructureError",
      fields: ["arn"],
    });
    expect(error.message).toContain("The resource's type has no read");
    expect(await runtime.state.get("other")).toMatchObject({
      output: { arn: "arn:role" },
    });
    runtime.close();
  });

  it("fails when a possible replace of a resource with no read that lacks a required output ends as noop", async () => {
    const Role = defineRole({ create: async () => ({ arn: "arn:role" }) });
    const createFn = vi.fn(async () => undefined);
    const Attachment = defineUnreadAttachment(
      createFn,
      async () => undefined,
      true,
    );
    const resources: BaseResource[] = [];
    const declare = (boundary?: string) => {
      const role = new Role("role", { config: { name: "role", boundary } });
      const attachment = new Attachment("attachment", {
        config: { name: "attachment", target: role.outputRef("arn") },
      });
      resources.splice(0, resources.length, role, attachment);
    };
    declare();
    const runtime = createRuntime(resources, "possible-replace-noop");
    await runtime.run("possible-replace-noop-1").catch(() => {});
    expect((await runtime.state.get("attachment"))?.output.arn).toBeUndefined();

    declare("b");
    const error = await runtime.run("possible-replace-noop-2").catch((e) => e);

    expect(error).toMatchObject({
      name: "SchemaStructureError",
      fields: ["arn"],
    });
    expect(error.message).toContain("The resource's type has no read");
    expect(await runtime.state.get("role")).toMatchObject({
      params: { name: "role", boundary: "b" },
    });
    expect(createFn).toHaveBeenCalledOnce();
    runtime.close();
  });

  it("deletes an orphan whose recorded config no longer passes its validator", async () => {
    let strict = false;
    const deleteSpy = vi.fn(async () => undefined);
    const Orphan = resource<{
      Key: { name: string };
      CreateParams: { name: string };
      UpdateParams: {};
      ReadResult: {};
    }>({
      type: "test/durable/validated-orphan",
      deletes: false,
      provider: "test",
    })
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          value: v.pipe(
            v.string(),
            v.check(() => !strict, "Rejected"),
          ),
          primaryKey: true,
          immutable: true,
        },
      })
      .defineOperations({ create: async () => undefined, delete: deleteSpy });
    const resources: BaseResource[] = [
      new Orphan("orphan", { config: { name: "orphan" } }),
    ];
    const runtime = createRuntime(resources, "validate-orphan", {
      registry: createResourceRegistry([Orphan]),
    });
    await runtime.run("validate-orphan-1");

    strict = true;
    resources.length = 0;
    await runtime.run("validate-orphan-2");

    expect(deleteSpy).toHaveBeenCalledOnce();
    expect(await runtime.state.get("orphan")).toBeUndefined();
    runtime.close();
  });
});
