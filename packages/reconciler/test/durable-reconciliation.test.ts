import * as v from "valibot";
import {
  REDELIVERY_DELAY_BASE,
  WorkflowRunner,
  type EffectClient,
  type HeapClient,
  type Runtime,
  type StoreClient,
} from "@notation/durable/runtime";
import { SqliteRuntime, createSqliteDb } from "@notation/durable/sqlite/node";
import {
  resource,
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  type ResourceDeletion,
  ResourceOperationPendingError,
  SchemaStructureError,
  ValueValidationError,
  mergeContributions,
  type BaseResource,
  type ResourceGroupRef,
  type ResourceType,
} from "@notation/resource";
import { setTimeout as sleep } from "node:timers/promises";
import pino from "pino";
import { createWorkflowRouter, workflow } from "@notation/durable";
import { describe, expect, it, vi } from "vitest";
import * as durable from "../src/durable";
import type { ReconcilerEvent } from "../src/events";
import { createPlan } from "../src/planner";
import {
  createResourceRegistry,
  type ResourceRegistry,
} from "../src/resource-registry";
import { ResourceTypeChangedError } from "../src/resource-type";
import { ResourceCycleError } from "../src/cycles";
import { instanceHash, type Overrides } from "../src/overrides";
import { findReportedError } from "../src/reported-error";
import { markError } from "@notation/blueprints-core/internal";
import { createProcessCrash, type ProcessCrash } from "@notation/test-utils";
import { defineWorld } from "./helpers/fake-cloud";
import { createRuntime as createCredentialsRuntime } from "./helpers/in-memory-runtime";

const logger = pino({ level: "silent" });

/**
 * A retry delay has to outlive the heap write that follows it. The workflow
 * loop continues inline for a delay that has already elapsed by the time it
 * is reached, so a delay shorter than a SQLite write runs the retry in the
 * same execution — which is the opposite of what these tests assert.
 */
const RETRY_AFTER_MS = 50;
const PAST_RETRY_MS = RETRY_AFTER_MS + 25;

describe("durable execution and replay", () => {
  it("waits durably for a retryable provider and persists after success", async () => {
    let attempts = 0;
    const PendingResource = resource({
      type: "test/durable/pending",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async (_params, context) => {
          attempts += 1;
          if (attempts === 1) {
            expect(context).toBeUndefined();
            throw new ResourceOperationPendingError("provider is not ready", {
              retryAfterMs: RETRY_AFTER_MS,
              callbackContext: { requestId: "request-123" },
            });
          }
          expect(context).toEqual({ requestId: "request-123" });
        },
        delete: async () => undefined,
      });
    const runtime = createRuntime(
      [new PendingResource("pending")],
      "durable-wait",
      { maxOperationAttempts: 3 },
    );

    await expect(runtime.run("wait-execution")).resolves.toMatchObject({
      status: "suspended",
      wakeAt: expect.any(Number),
    });
    expect(attempts).toBe(1);

    await sleep(PAST_RETRY_MS);
    await runtime.run("wait-execution");
    expect(attempts).toBe(2);
    expect(await runtime.state.get("pending")).toMatchObject({
      id: "pending",
      lastOperation: "create",
      version: 2,
    });
    runtime.close();
  });

  it("resumes after a crash following the create checkpoint", async () => {
    const create = vi.fn(async () => undefined);
    const TestResource = resource({
      type: "test/durable/resume",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({ create, delete: async () => undefined });
    const runtime = createRuntime(
      [new TestResource("resume")],
      "crash-resume",
      { crashAfterStep: "notation:deploy:resume:create:remote:effect:0" },
    );

    await expect(runtime.run("resume-execution")).rejects.toThrow(
      "simulated process crash",
    );
    expect(create).toHaveBeenCalledOnce();
    expect(await runtime.state.get("resume")).toMatchObject({
      lastOperation: "creating",
    });

    await runtime.run("resume-execution");
    expect(create).toHaveBeenCalledOnce();
    expect(await runtime.state.get("resume")).toMatchObject({ version: 2 });
    runtime.close();
  });

  it("reads a create interrupted before its outcome was recorded instead of creating again", async () => {
    const create = vi.fn(async () => undefined);
    const read = vi.fn(async () => ({ name: "app" }));
    const TestResource = resource({
      type: "test/durable/effect-read",
      provider: "test",
    })
      // Cast: a resource declared without API types constrains every schema
      // key to be a key of an `any` API schema, which no named key satisfies.
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create,
        read,
        delete: async () => undefined,
      });
    const runtime = createRuntime(
      [new TestResource("looked-up", { config: { name: "app" } as any })],
      "effect-read",
      { failSettle: 1 },
    );

    await expect(runtime.run("lookup-execution")).rejects.toMatchObject({
      name: "InfrastructureError",
    });
    expect(create).toHaveBeenCalledOnce();

    await runtime.run("lookup-execution");
    expect(create).toHaveBeenCalledOnce();
    // The lookup, then the read of the takeover.
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenNthCalledWith(1, { name: "app" }, undefined, {
      name: "app",
    });
    expect(await runtime.state.get("looked-up")).toMatchObject({
      output: { name: "app" },
      version: 2,
    });
    runtime.close();
  });

  it("creates again after an interrupted create when the resource cannot be looked up", async () => {
    const create = vi.fn(async () => undefined);
    const TestResource = resource({
      type: "test/durable/effect-no-read",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({ create, delete: async () => undefined });
    const runtime = createRuntime(
      [new TestResource("no-read")],
      "effect-no-read",
      { failSettle: 1 },
    );

    await expect(runtime.run("no-read-execution")).rejects.toMatchObject({
      name: "InfrastructureError",
    });
    await runtime.run("no-read-execution");
    expect(create).toHaveBeenCalledTimes(2);
    expect(await runtime.state.get("no-read")).toMatchObject({ version: 2 });
    runtime.close();
  });

  it("finds a resource made by a create with an unknown outcome", async () => {
    const create = vi.fn(async () => {
      throw new ResourceCreationUnknownError("socket timed out");
    });
    // The first find runs before the create.
    const find = vi
      .fn()
      .mockRejectedValueOnce(new ResourceNotFoundError("not found"))
      .mockResolvedValue({ remoteId: "remote-1" });
    const TestResource = resource({
      type: "test/durable/effect-find",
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
        // Cast: a schema declared without API types infers no primary key.
        create: create as any,
        find: find as any,
        read: async (key: any) => key,
        delete: async () => undefined,
      });
    const runtime = createRuntime([new TestResource("found")], "effect-find");

    await expect(runtime.run("find-execution")).resolves.toMatchObject({
      status: "suspended",
    });
    runtime.advance(1_000);
    await runtime.run("find-execution");

    expect(create).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith({}, undefined);
    expect(find).toHaveBeenCalledWith({});
    expect(await runtime.state.get("found")).toMatchObject({
      output: { remoteId: "remote-1" },
      version: 2,
    });
    runtime.close();
  });

  it("looks a create with an unknown outcome up again when the read is throttled", async () => {
    const create = vi
      .fn()
      .mockRejectedValueOnce(
        new ResourceCreationUnknownError("socket timed out"),
      )
      .mockResolvedValue(undefined);
    const read = vi
      .fn()
      .mockRejectedValueOnce(
        new ResourceOperationPendingError("rate limited", {
          retryAfterMs: RETRY_AFTER_MS,
          throttled: true,
        }),
      )
      .mockRejectedValueOnce(new ResourceNotFoundError("not found"))
      .mockResolvedValue({ name: "app" });
    const TestResource = resource({
      type: "test/durable/effect-throttled-read",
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
        create,
        read,
        delete: async () => undefined,
      });
    const runtime = createRuntime(
      [new TestResource("throttled", { config: { name: "app" } as any })],
      "effect-throttled-read",
    );

    await expect(runtime.run("throttled-execution")).resolves.toMatchObject({
      status: "suspended",
    });
    runtime.advance(1_000);
    await expect(runtime.run("throttled-execution")).resolves.toMatchObject({
      status: "suspended",
    });
    runtime.advance(1_000);
    await runtime.run("throttled-execution");

    // The throttled read didn't count as finding the resource, so the
    // lookup ran again, found nothing, and the create ran a second time.
    expect(create).toHaveBeenCalledTimes(2);
    expect(await runtime.state.get("throttled")).toMatchObject({
      output: { name: "app" },
      version: 3,
    });
    runtime.close();
  });

  it("fails a create with an unknown outcome when the resource cannot be looked up", async () => {
    const create = vi.fn(async () => {
      throw new ResourceCreationUnknownError("socket timed out");
    });
    const TestResource = resource({
      type: "test/durable/effect-unfindable",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create,
        delete: async () => undefined,
      });
    const runtime = createRuntime(
      [new TestResource("unfindable")],
      "effect-unfindable",
    );

    await expect(runtime.run("unfindable-execution")).rejects.toThrow(
      "socket timed out",
    );
    expect(create).toHaveBeenCalledOnce();
    expect(await runtime.state.get("unfindable")).toMatchObject({
      lastOperation: "creating",
    });
    runtime.close();
  });

  it("fails a create whose outcome stays unknown after the attempt limit", async () => {
    const create = vi.fn(async () => {
      throw new ResourceCreationUnknownError("socket timed out");
    });
    // The first find runs before the create.
    const find = vi
      .fn()
      .mockRejectedValueOnce(new ResourceNotFoundError("not found"))
      .mockRejectedValue(new Error("access denied"));
    const TestResource = resource({
      type: "test/durable/effect-unknown",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create,
        find,
        delete: async () => undefined,
      });
    const runtime = createRuntime(
      [new TestResource("unknown")],
      "effect-unknown",
      { maxOperationAttempts: 2 },
    );

    await expect(runtime.run("unknown-execution")).resolves.toMatchObject({
      status: "suspended",
    });
    runtime.advance(1_000);
    await expect(runtime.run("unknown-execution")).rejects.toMatchObject({
      name: "WorkflowEffectError",
      code: "EFFECT_OUTCOME_UNKNOWN",
    });
    expect(create).toHaveBeenCalledOnce();
    expect(find).toHaveBeenCalledTimes(2);
    expect(await runtime.state.get("unknown")).toMatchObject({
      lastOperation: "creating",
    });
    runtime.close();
  });

  it("stops looking up a create with an unknown outcome after the lookup limit", async () => {
    const create = vi.fn(async () => {
      throw new ResourceCreationUnknownError("socket timed out");
    });
    // The first find runs before the create.
    const find = vi
      .fn()
      .mockRejectedValueOnce(new ResourceNotFoundError("not found"))
      .mockRejectedValue(new Error("access denied"));
    const TestResource = resource({
      type: "test/durable/effect-capped",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create,
        find,
        delete: async () => undefined,
      });
    const runtime = createRuntime([new TestResource("capped")], "capped");

    for (let n = 1; n < 10; n += 1) {
      await expect(runtime.run("capped-execution")).resolves.toMatchObject({
        status: "suspended",
      });
      runtime.advance(1_000);
    }
    const error = await runtime.run("capped-execution").catch((e) => e);
    expect(error).toMatchObject({
      code: "EFFECT_OUTCOME_UNKNOWN",
      message: expect.stringMatching(
        /still unknown after 10 attempts\. The last attempt ended with: access denied$/,
      ),
      cause: expect.objectContaining({ message: "access denied" }),
    });
    expect(find).toHaveBeenCalledTimes(10);
    runtime.close();
  });

  it("reports the error of the last create when a create's outcome stays unknown", async () => {
    let calls = 0;
    const create = vi.fn(async () => {
      calls += 1;
      throw new ResourceCreationUnknownError(`socket timed out (${calls})`);
    });
    const find = vi
      .fn()
      .mockRejectedValue(new ResourceNotFoundError("not found"));
    const TestResource = resource({
      type: "test/durable/effect-unknown-create",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create,
        find,
        delete: async () => undefined,
      });
    const runtime = createRuntime(
      [new TestResource("timed-out")],
      "unknown-create",
      { maxOperationAttempts: 2 },
    );

    await expect(runtime.run("timed-out-execution")).resolves.toMatchObject({
      status: "suspended",
    });
    runtime.advance(1_000);
    const error = await runtime.run("timed-out-execution").catch((e) => e);

    expect(create).toHaveBeenCalledTimes(2);
    expect(error).toMatchObject({
      name: "WorkflowEffectError",
      code: "EFFECT_OUTCOME_UNKNOWN",
      message: expect.stringMatching(
        /The last attempt ended with: socket timed out \(2\)$/,
      ),
    });
    expect(ResourceCreationUnknownError.is(error.cause)).toBe(true);
    runtime.close();
  });

  it("resumes after a crash following the delete checkpoint", async () => {
    const remove = vi.fn(async () => undefined);
    const TestResource = resource({
      type: "test/durable/destroy-resume",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({ create: async () => undefined, delete: remove });
    const runtime = createRuntime(
      [new TestResource("destroyed")],
      "destroy-crash-resume",
      { crashAfterStep: "notation:destroy:destroyed:delete:remote:attempt:0" },
    );

    await runtime.run("deploy-before-destroy");
    await expect(runtime.destroy("destroy-execution")).rejects.toThrow(
      "simulated process crash",
    );
    expect(remove).toHaveBeenCalledOnce();
    expect(await runtime.state.get("destroyed")).toBeDefined();

    await runtime.destroy("destroy-execution");
    expect(remove).toHaveBeenCalledOnce();
    expect(await runtime.state.get("destroyed")).toBeUndefined();
    runtime.close();
  });

  it("waits durably for a retryable delete before removing state", async () => {
    let attempts = 0;
    const PendingDelete = resource({
      type: "test/durable/pending-delete",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        delete: async () => {
          attempts += 1;
          if (attempts === 1) {
            throw new ResourceOperationPendingError("delete is not ready", {
              retryAfterMs: RETRY_AFTER_MS,
            });
          }
        },
      });
    const runtime = createRuntime(
      [new PendingDelete("pending-delete")],
      "durable-destroy-wait",
      { maxOperationAttempts: 3 },
    );

    await runtime.run("deploy-before-wait");
    await runtime.destroy("destroy-wait");
    expect(attempts).toBe(1);
    expect(await runtime.state.get("pending-delete")).toBeDefined();

    await sleep(PAST_RETRY_MS);
    await runtime.destroy("destroy-wait");
    expect(attempts).toBe(2);
    expect(await runtime.state.get("pending-delete")).toBeUndefined();
    runtime.close();
  });

  it("marks the error of a failed operation as reported", async () => {
    const FailingDelete = resource({
      type: "test/durable/failing-delete",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        delete: async () => {
          throw new Error("bucket is not empty", {
            cause: new Error("409"),
          });
        },
      });
    const runtime = createRuntime(
      [new FailingDelete("bucket")],
      "durable-reported-error",
    );

    await runtime.run("deploy-before-failed-delete");
    const error = await runtime.destroy("failed-delete").catch((e) => e);
    expect(error.message).toBe("bucket is not empty");
    expect(findReportedError(error)).toBe(error);
    expect(error.reportedOperation).toEqual({
      operation: "delete",
      resourceId: "bucket",
    });
    runtime.close();
  });

  it("waits when a resource reports that its post-write read is pending", async () => {
    let reads = 0;
    const EventuallyReadable = resource({
      type: "test/durable/eventually-readable",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        read: async () => {
          reads += 1;
          if (reads === 1) {
            throw new ResourceOperationPendingError(
              "resource is not visible yet",
              { retryAfterMs: RETRY_AFTER_MS },
            );
          }
          return {} as const;
        },
        delete: async () => undefined,
      });
    const runtime = createRuntime(
      [new EventuallyReadable("eventually-readable")],
      "post-write-read",
      { maxOperationAttempts: 3 },
    );

    await runtime.run("post-write-read-execution");
    expect(reads).toBe(1);
    expect(await runtime.state.get("eventually-readable")).toMatchObject({
      lastOperation: "create",
      needsRead: true,
    });

    await sleep(PAST_RETRY_MS);
    await runtime.run("post-write-read-execution");
    expect(reads).toBe(2);
    expect(await runtime.state.get("eventually-readable")).toMatchObject({
      version: 3,
    });
    expect(
      (await runtime.state.get("eventually-readable"))!.needsRead,
    ).toBeUndefined();
    runtime.close();
  });

  it("does not infer that not-found after a write is pending", async () => {
    const MissingAfterCreate = resource({
      type: "test/durable/missing-after-create",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        read: async () => {
          throw new ResourceNotFoundError("resource is absent");
        },
        delete: async () => undefined,
      });
    const runtime = createRuntime(
      [new MissingAfterCreate("missing-after-create")],
      "missing-after-create",
    );

    await expect(runtime.run("missing-after-create-execution")).rejects.toThrow(
      "resource is absent",
    );
    expect(await runtime.state.get("missing-after-create")).toMatchObject({
      lastOperation: "create",
      needsRead: true,
    });
    runtime.close();
  });
});

describe("recoverable creates", () => {
  type NamedRemote = { name: string; path: string; description?: string };

  /**
   * A resource whose provider keeps one resource per name, as IAM keeps
   * roles, and refuses a second create of a name with
   * `ResourceAlreadyExistsError`. `hiddenReads` makes that many reads report
   * the resource as not found, as a provider whose reads lag behind does.
   */
  function defineNamed(type: ResourceType) {
    const remote = new Map<string, NamedRemote>();
    const calls: string[] = [];
    const control: {
      hiddenReads?: number;
      /** Create makes nothing, and throws this. */
      failCreate?: Error;
      keepOnDelete?: boolean;
      /** The params that read does not return. */
      unread?: string[];
    } = {};
    const Named = resource({ type, provider: "test" })
      // Cast: see "reads a create interrupted before its outcome was
      // recorded instead of creating again".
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
        },
        read: async (key: any) => {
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
    const Computed = resource({ type, provider: "test" })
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
    const Assigned = resource({ type, provider: "test" })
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
    const Refused = resource({ type, provider: "test" })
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

describe("durable values", () => {
  it("records a date in provider output as a date", async () => {
    const DatedResource = resource<{
      Key: {};
      CreateParams: {};
      UpdateParams: {};
      ReadResult: { CreatedDate: Date };
    }>({ type: "test/durable/dated", provider: "test" })
      .defineSchema({
        CreatedDate: {
          propertyType: "computed",
          presence: "required",
          value: v.date(),
        },
      })
      .defineOperations({
        create: async () => undefined,
        read: async () => ({
          CreatedDate: new Date("2026-07-22T00:00:00.000Z"),
          Undeclared: new Date(),
        }),
        delete: async () => undefined,
      });
    const runtime = createRuntime([new DatedResource("dated")], "dated");

    await runtime.run("dated-execution");

    expect((await runtime.state.get("dated"))?.output).toEqual({
      CreatedDate: new Date("2026-07-22T00:00:00.000Z"),
    });
    runtime.close();
  });

  it("rejects a provider output that is not a durable value", async () => {
    const BytesResource = resource<{
      Key: {};
      CreateParams: {};
      UpdateParams: {};
      ReadResult: { Payload: string };
    }>({ type: "test/durable/bytes", provider: "test" })
      .defineSchema({
        Payload: {
          propertyType: "computed",
          presence: "required",
          value: v.string(),
        },
      })
      .defineOperations({
        create: async () => undefined,
        // The type rejects a Buffer, so only an untyped provider can return
        // one.
        read: async () => ({ Payload: Buffer.from("bytes") }) as any,
        delete: async () => undefined,
      });
    const runtime = createRuntime([new BytesResource("bytes")], "bytes");

    await expect(runtime.run("bytes-execution")).rejects.toMatchObject({
      name: "WorkflowValueError",
      code: "INVALID_STEP_VALUE",
    });
    expect(await runtime.state.get("bytes")).toMatchObject({
      lastOperation: "create",
      needsRead: true,
    });
    runtime.close();
  });

  // `after` depends on `bytes`. If the node of `bytes` caught the error,
  // deploy would report it in a ResourcesFailedError, as a failure of
  // `bytes` that blocks `after`.
  it("stops the deploy for a value that is not durable, rather than failing its resource", async () => {
    const BytesResource = resource<{
      Key: {};
      CreateParams: {};
      UpdateParams: {};
      ReadResult: { Payload: string };
    }>({ type: "test/durable/bytes", provider: "test" })
      .defineSchema({
        Payload: {
          propertyType: "computed",
          presence: "required",
          value: v.string(),
        },
      })
      .defineOperations({
        create: async () => undefined,
        read: async () => ({ Payload: Buffer.from("bytes") }) as any,
        delete: async () => undefined,
      });
    const bytes = new BytesResource("bytes");
    const after = new BytesResource("after", { dependencies: { bytes } });
    const runtime = createRuntime([bytes, after], "bytes-dependent");

    await expect(
      runtime.run("bytes-dependent-execution"),
    ).rejects.toMatchObject({
      name: "WorkflowValueError",
      code: "INVALID_STEP_VALUE",
    });
    runtime.close();
  });

  it("passes a date in a callback context to the next attempt", async () => {
    const contexts: unknown[] = [];
    const PendingResource = resource({
      type: "test/durable/dated-context",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async (_params, context) => {
          contexts.push(context);
          if (contexts.length === 1) {
            throw new ResourceOperationPendingError("provider is not ready", {
              retryAfterMs: RETRY_AFTER_MS,
              callbackContext: {
                startedAt: new Date("2026-07-22T00:00:00.000Z"),
              },
            });
          }
        },
        delete: async () => undefined,
      });
    const runtime = createRuntime(
      [new PendingResource("dated-context")],
      "dated-context",
      { maxOperationAttempts: 3 },
    );

    await expect(runtime.run("dated-context-execution")).resolves.toMatchObject(
      { status: "suspended" },
    );
    await sleep(PAST_RETRY_MS);
    await runtime.run("dated-context-execution");

    expect(contexts).toEqual([
      undefined,
      { startedAt: new Date("2026-07-22T00:00:00.000Z") },
    ]);
    expect((contexts[1] as { startedAt: unknown }).startedAt).toBeInstanceOf(
      Date,
    );
    expect(await runtime.state.get("dated-context")).toMatchObject({
      version: 2,
    });
    runtime.close();
  });
});

describe("dependency ordering", () => {
  it("destroys dependents before their dependencies", async () => {
    const order: string[] = [];
    const Dependency = resource({
      type: "test/durable/dependency",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        delete: async () => void order.push("dependency"),
      });
    const Dependent = resource({
      type: "test/durable/dependent",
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

describe("conditional state persistence", () => {
  it("rejects a state write whose snapshot another writer has moved past", async () => {
    const RaceResource = resource({
      type: "test/durable/write-race",
      provider: "test",
    })
      // Cast: a resource declared without API types constrains every schema
      // key to be a key of an `any` API schema, which no named key satisfies.
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async () => undefined,
        // Moves the store on between the workflow reading its snapshot and
        // persisting against it, which is what the conditional write guards.
        update: async () => {
          await runtime.storeClient.updateStore({
            definition: durable.resourceStateStore,
            id: runtime.state.storeId("raced"),
            updater: (draft: any) => {
              draft.lastOperationAt = "1999-01-01T00:00:00.000Z";
            },
          });
        },
        delete: async () => undefined,
      });
    const resources = [
      new RaceResource("raced", { config: { name: "before" } }),
    ];
    const runtime = createRuntime(resources, "write-race");

    await runtime.run("deploy-1");
    resources[0] = new RaceResource("raced", { config: { name: "after" } });

    await expect(runtime.run("deploy-2")).rejects.toMatchObject({
      name: "VersionConflict",
    });
    // The losing write left the other writer's record intact.
    // Version 3 is the deploy's own write before the update.
    expect(await runtime.state.get("raced")).toMatchObject({
      version: 4,
      lastOperationAt: "1999-01-01T00:00:00.000Z",
    });
    runtime.close();
  });

  it("rejects a state removal whose snapshot another writer has moved past", async () => {
    const RaceResource = resource({
      type: "test/durable/delete-race",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        delete: async () => {
          await runtime.storeClient.updateStore({
            definition: durable.resourceStateStore,
            id: runtime.state.storeId("delete-raced"),
            updater: (draft: any) => {
              draft.lastOperationAt = "1999-01-01T00:00:00.000Z";
            },
          });
        },
      });
    const runtime = createRuntime(
      [new RaceResource("delete-raced")],
      "delete-race",
    );

    await runtime.run("deploy-1");
    await expect(runtime.destroy("destroy-1")).rejects.toMatchObject({
      name: "VersionConflict",
      // A conflict names the version the record moved to; only a genuinely
      // absent record may be reported as "missing".
      message: expect.stringMatching(/expected 2, got 3$/),
    });
    // State survives a removal that could not be proven safe.
    expect(await runtime.state.get("delete-raced")).toBeDefined();
    runtime.close();
  });

  // A record deleted and created again under the same ID starts back at the
  // version the workflow's snapshot was read at, so only the store's instance
  // ID tells the two records apart.
  it("rejects a state write whose record was deleted and created again", async () => {
    let recreatedInstanceId: string | undefined;
    const RaceResource = resource({
      type: "test/durable/write-recreate-race",
      provider: "test",
    })
      // Cast: see "rejects a state write whose snapshot another writer has
      // moved past".
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async () => undefined,
        update: async () => {
          recreatedInstanceId = await recreateResourceState(
            runtime.storeClient,
            runtime.state.storeId("recreated"),
            "recreated",
          );
        },
        delete: async () => undefined,
      });
    const resources = [
      new RaceResource("recreated", { config: { name: "before" } }),
    ];
    const runtime = createRuntime(resources, "write-recreate-race");

    await runtime.run("deploy-1");
    const original = await runtime.state.snapshot("recreated");
    resources[0] = new RaceResource("recreated", {
      config: { name: "after" },
    });

    await expect(runtime.run("deploy-2")).rejects.toMatchObject({
      name: "VersionConflict",
    });
    // The version alone would have let the write through: it is the one that
    // the deploy's own write before the update left.
    const current = await runtime.state.snapshot("recreated");
    expect(current).toMatchObject({
      instanceId: recreatedInstanceId,
      version: original!.version + 1,
      state: { lastOperationAt: "1999-01-01T00:00:00.000Z" },
    });
    expect(current!.instanceId).not.toBe(original!.instanceId);
    runtime.close();
  });

  it("rejects a state removal whose record was deleted and created again", async () => {
    let recreatedInstanceId: string | undefined;
    const RaceResource = resource({
      type: "test/durable/delete-recreate-race",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        delete: async () => {
          recreatedInstanceId = await recreateResourceState(
            runtime.storeClient,
            runtime.state.storeId("delete-recreated"),
            "delete-recreated",
          );
        },
      });
    const runtime = createRuntime(
      [new RaceResource("delete-recreated")],
      "delete-recreate-race",
    );

    await runtime.run("deploy-1");
    const original = await runtime.state.snapshot("delete-recreated");

    await expect(runtime.destroy("destroy-1")).rejects.toMatchObject({
      name: "VersionConflict",
    });
    // The record created after the snapshot was read survives.
    const current = await runtime.state.snapshot("delete-recreated");
    expect(current).toMatchObject({
      instanceId: recreatedInstanceId,
      version: original!.version,
      state: { lastOperationAt: "1999-01-01T00:00:00.000Z" },
    });
    expect(current!.instanceId).not.toBe(original!.instanceId);
    runtime.close();
  });
});

describe("deployment hold", () => {
  it("serializes concurrent deployments through durable store waiting", async () => {
    let unblockCreate!: () => void;
    const blocked = new Promise<void>((resolve) => {
      unblockCreate = resolve;
    });
    let started!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const create = vi.fn(async () => {
      started();
      await blocked;
    });
    const TestResource = resource({
      type: "test/durable/concurrent",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({ create, delete: async () => undefined });
    const runtime = createRuntime([new TestResource("shared")], "concurrent");

    const first = runtime.run("deployment-a");
    await createStarted;
    await runtime.run("deployment-b");
    expect(create).toHaveBeenCalledOnce();

    unblockCreate();
    await first;
    // Releasing the hold wakes the waiting execution.
    await runtime.run("deployment-b");

    expect(create).toHaveBeenCalledOnce();
    expect(await runtime.state.values()).toHaveLength(1);
    runtime.close();
  });

  it("releases the deployment hold when the workflow throws", async () => {
    let failCreate = true;
    const create = vi.fn(async () => {
      if (failCreate) throw new Error("create rejected");
    });
    const Resource = resource({
      type: "test/durable/hold-release",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({ create, delete: async () => undefined });
    const runtime = createRuntime([new Resource("held")], "hold-release");

    await expect(runtime.run("failed-execution")).rejects.toThrow(
      "create rejected",
    );
    expect(await runtime.execution("failed-execution")).toMatchObject({
      status: "failed",
    });
    expect(await readHolder(runtime, "hold-release")).toBeNull();

    failCreate = false;
    await runtime.run("later-execution");
    expect(await runtime.state.get("held")).toMatchObject({
      lastOperation: "create",
    });
    runtime.close();
  });

  it("keeps the deployment hold when a delivery ends with an infrastructure error", async () => {
    const holders: Array<string | null> = [];
    const Resource = resource({
      type: "test/durable/hold-replay",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => {
          holders.push(await readHolder(runtime, "hold-replay"));
        },
        delete: async () => undefined,
      });
    const runtime = createRuntime(
      [new Resource("first"), new Resource("second")],
      "hold-replay",
      { crashAfterStep: "notation:deploy:first:create:remote:effect:0" },
    );

    await expect(runtime.run("replayed-execution")).rejects.toThrow(
      "simulated process crash",
    );
    expect(await readHolder(runtime, "hold-replay")).toBe("replayed-execution");

    await runtime.run("replayed-execution");
    // The second resource's create is the first uncached work after the
    // crash, so it observes the hold the redelivered execution runs under.
    expect(holders).toEqual(["replayed-execution", "replayed-execution"]);
    expect(await readHolder(runtime, "hold-replay")).toBeNull();
    runtime.close();
  });

  it("emits a hold waiting event when another execution holds the deployment", async () => {
    let unblockCreate!: () => void;
    const blocked = new Promise<void>((resolve) => {
      unblockCreate = resolve;
    });
    let started!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const TestResource = resource({
      type: "test/durable/hold",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => {
          started();
          await blocked;
        },
        delete: async () => undefined,
      });
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime([new TestResource("held")], "hold-waiting", {
      emit: (event) => void events.push(event),
    });

    const first = runtime.run("holder-execution");
    await createStarted;
    await runtime.run("waiter-execution");

    expect(
      events.find((event) => event.event === "reconciler.hold.waiting"),
    ).toMatchObject({
      level: "warn",
      deploymentId: "hold-waiting",
      executionId: "waiter-execution",
      holderExecutionId: "holder-execution",
    });

    unblockCreate();
    await first;
    runtime.close();
  });
});

describe("deployment hold lease", () => {
  // Longer than the clock skip after a crashed delivery.
  const LEASE = 10 * REDELIVERY_DELAY_BASE;

  function defineCounted(type: string, create = vi.fn(async () => {})) {
    const Resource = resource({ type: type as ResourceType, provider: "test" })
      .defineSchema({})
      .defineOperations({ create, delete: async () => undefined });
    return { Resource, create };
  }

  function holdOf(runtime: ReturnType<typeof createRuntime>, id: string) {
    return runtime.storeClient.store(durable.deploymentHoldStore, id);
  }

  it("lets a second run acquire the hold of a killed run once its lease expires", async () => {
    const { Resource, create } = defineCounted("test/durable/lease-killed");
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime([new Resource("held")], "lease-killed", {
      leaseDuration: LEASE,
      crashAfterStep: "notation:hold:acquire:0",
      emit: (event) => void events.push(event),
    });

    await expect(runtime.run("killed")).rejects.toThrow(
      "simulated process crash",
    );
    await runtime.lease("killed").stop();
    expect(await readHolder(runtime, "lease-killed")).toBe("killed");

    await expect(runtime.run("rerun")).resolves.toMatchObject({
      status: "suspended",
    });
    expect(create).not.toHaveBeenCalled();
    expect(
      events.filter((event) => event.event === "reconciler.hold.waiting"),
    ).toEqual([
      expect.objectContaining({
        executionId: "rerun",
        holderExecutionId: "killed",
      }),
    ]);

    runtime.advance(LEASE);
    await runtime.run("rerun");
    expect(create).toHaveBeenCalledOnce();
    expect(await readHolder(runtime, "lease-killed")).toBeNull();
    runtime.close();
  });

  it("lets another waiting run acquire the hold when the first run that took it is killed", async () => {
    const { Resource, create } = defineCounted("test/durable/lease-several");
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime([new Resource("held")], "lease-several", {
      leaseDuration: LEASE,
      crashAfterStep: "notation:hold:acquire:1",
      emit: (event) => void events.push(event),
    });
    await holdOf(runtime, "lease-several").update(() => ({
      holder: {
        executionId: "dead",
        expiresAt: runtime.runtime.clock() + LEASE,
      },
    }));

    for (const id of ["first", "second"]) {
      await expect(runtime.run(id)).resolves.toMatchObject({
        status: "suspended",
      });
    }
    runtime.advance(LEASE);
    await expect(runtime.run("first")).rejects.toThrow(
      "simulated process crash",
    );
    await runtime.lease("first").stop();
    expect(await readHolder(runtime, "lease-several")).toBe("first");

    // The second run wakes because the holder changed, and waits for the
    // lease of the first.
    await expect(runtime.run("second")).resolves.toMatchObject({
      status: "suspended",
    });
    expect(create).not.toHaveBeenCalled();

    runtime.advance(LEASE);
    await runtime.run("second");
    expect(create).toHaveBeenCalledOnce();
    expect(await readHolder(runtime, "lease-several")).toBeNull();
    expect(
      events
        .filter((event) => event.event === "reconciler.hold.waiting")
        .map((event) => event.executionId),
    ).toEqual(["first", "second"]);
    runtime.close();
  });

  it("waits for a live holder for longer than the lease, until it releases the hold", async () => {
    let unblock!: () => void;
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    let started!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const create = vi.fn(async () => {
      if (create.mock.calls.length > 1) return;
      started();
      await blocked;
    });
    const { Resource } = defineCounted("test/durable/lease-live", create);
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime([new Resource("held")], "lease-live", {
      leaseDuration: 200,
      renewInterval: 20,
      emit: (event) => void events.push(event),
    });

    const first = runtime.run("live");
    await createStarted;
    await expect(runtime.run("waiter")).resolves.toMatchObject({
      status: "suspended",
    });
    for (let wait = 0; wait < 3; wait++) {
      await sleep(250);
      await expect(runtime.run("waiter")).resolves.toMatchObject({
        status: "suspended",
      });
    }
    expect(create).toHaveBeenCalledOnce();

    unblock();
    await first;
    await runtime.run("waiter");
    expect(await readHolder(runtime, "lease-live")).toBeNull();
    expect(
      events.filter((event) => event.event === "reconciler.hold.waiting"),
    ).toHaveLength(1);
    runtime.close();
  });

  it("fails a waiting run whose lease was released instead of taking the hold", async () => {
    let unblock!: () => void;
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    let started!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const create = vi.fn(async () => {
      if (create.mock.calls.length > 1) return;
      started();
      await blocked;
    });
    const { Resource } = defineCounted("test/durable/lease-aborted", create);
    const runtime = createRuntime([new Resource("held")], "lease-aborted", {
      leaseDuration: LEASE,
    });

    const first = runtime.run("holder");
    await createStarted;
    await expect(runtime.run("aborted")).resolves.toMatchObject({
      status: "suspended",
    });
    // As after Ctrl-C in a host that goes on running the execution.
    await runtime.lease("aborted").release();

    unblock();
    await first;
    const hold = holdOf(runtime, "lease-aborted");
    const released = await hold.get();
    await expect(runtime.run("aborted")).rejects.toMatchObject({
      name: "DeploymentHoldLostError",
    });
    expect(create).toHaveBeenCalledOnce();
    // The run wrote nothing to the hold: it neither took nor released it.
    expect((await hold.get()).version).toBe(released.version);
    runtime.close();
  });

  it("renews an expired lease that no other run took, and continues", async () => {
    const create = vi.fn(async () => {
      // The process sleeps past the end of its lease.
      runtime.advance(LEASE * 2);
    });
    const { Resource } = defineCounted("test/durable/lease-renewed", create);
    const runtime = createRuntime(
      [new Resource("first"), new Resource("second")],
      "lease-renewed",
      { leaseDuration: LEASE },
    );

    await runtime.run("sleeper");
    expect(create).toHaveBeenCalledTimes(2);
    expect(await readHolder(runtime, "lease-renewed")).toBeNull();
    runtime.close();
  });

  it.each([
    {
      name: "fails before its next cloud operation when another execution took the hold",
      holder: () => ({ executionId: "other", expiresAt: Date.now() + 60_000 }),
      left: "other",
    },
    {
      name: "fails when it finds the hold released by another execution, and doesn't take it again",
      holder: () => null,
      left: null,
    },
  ])("$name", async ({ holder, left }) => {
    const create = vi.fn(async () => {
      if (create.mock.calls.length > 1) return;
      runtime.advance(LEASE * 2);
      await holdOf(runtime, "lease-lost").update(() => ({ holder: holder() }));
    });
    const { Resource } = defineCounted("test/durable/lease-lost", create);
    // The second depends on the first, so that its create is the next
    // operation.
    const first = new Resource("first");
    const second = new Resource("second");
    second.dependOn(first);
    const runtime = createRuntime([first, second], "lease-lost", {
      leaseDuration: LEASE,
    });

    await expect(runtime.run("asleep")).rejects.toMatchObject({
      name: "DeploymentHoldLostError",
    });
    expect(create).toHaveBeenCalledOnce();
    expect(await readHolder(runtime, "lease-lost")).toBe(left);
    await expect(runtime.lease("asleep").assertHeld()).rejects.toBeInstanceOf(
      durable.DeploymentHoldLostError,
    );
    runtime.close();
  });

  it("leaves the creating record when a create attempt finds the hold lost", async () => {
    const create = vi.fn(async () => {
      if (create.mock.calls.length > 1) return;
      runtime.advance(LEASE * 2);
      await holdOf(runtime, "lease-lost-create").update(() => ({
        holder: { executionId: "other", expiresAt: Date.now() + 60_000 },
      }));
      throw new ResourceOperationPendingError("not ready", {
        retryAfterMs: RETRY_AFTER_MS,
      });
    });
    const { Resource } = defineCounted(
      "test/durable/lease-lost-create",
      create,
    );
    const runtime = createRuntime([new Resource("held")], "lease-lost-create", {
      leaseDuration: LEASE,
    });

    await expect(runtime.run("asleep")).resolves.toMatchObject({
      status: "suspended",
    });
    await sleep(PAST_RETRY_MS);
    await expect(runtime.run("asleep")).rejects.toMatchObject({
      name: "DeploymentHoldLostError",
    });
    expect(create).toHaveBeenCalledOnce();
    // The lost holder doesn't write the record that the create started from.
    expect(await runtime.state.get("held")).toMatchObject({
      lastOperation: "creating",
    });
    expect(await readHolder(runtime, "lease-lost-create")).toBe("other");
    runtime.close();
  });

  it("fails a destroy before its next delete when another execution took the hold", async () => {
    const remove = vi.fn(async () => {
      if (remove.mock.calls.length > 1) return;
      runtime.advance(LEASE * 2);
      await holdOf(runtime, "lease-destroy").update(() => ({
        holder: { executionId: "other", expiresAt: Date.now() + 60_000 },
      }));
    });
    const Resource = resource({
      type: "test/durable/lease-destroy",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({ create: async () => undefined, delete: remove });
    // Destroy deletes the dependent first, and deletes the resource it
    // depends on only after that.
    const first = new Resource("first");
    const runtime = createRuntime(
      [first, new Resource("second", { dependencies: { first } })],
      "lease-destroy",
      { leaseDuration: LEASE },
    );
    await runtime.run("deploy");

    await expect(runtime.destroy("destroy")).rejects.toMatchObject({
      name: "DeploymentHoldLostError",
    });
    expect(remove).toHaveBeenCalledOnce();
    expect(await runtime.state.get("first")).toBeDefined();
    expect(await readHolder(runtime, "lease-destroy")).toBe("other");
    runtime.close();
  });

  it("stops a destroy whose hold is lost while several deletes run, and starts no other delete", async () => {
    const deleted: string[] = [];
    const define = (id: string, remove: () => Promise<void>) =>
      resource({
        type: `test/durable/lease-destroy-${id}` as ResourceType,
        provider: "test",
      })
        .defineSchema({})
        .defineOperations({
          create: async () => undefined,
          delete: async () => {
            deleted.push(id);
            await remove();
          },
        });
    const Parent = define("parent", async () => {});
    const Taker = define("taker", async () => {
      runtime.advance(LEASE * 2);
      await holdOf(runtime, "lease-destroy-graph").update(() => ({
        holder: { executionId: "other", expiresAt: Date.now() + 60_000 },
      }));
    });
    const Waiter = define("waiter", async () => {
      throw new ResourceOperationPendingError("not ready", {
        retryAfterMs: RETRY_AFTER_MS,
      });
    });
    const parent = new Parent("parent");
    const runtime = createRuntime(
      [
        parent,
        new Taker("taker", { dependencies: { parent } }),
        new Waiter("waiter", { dependencies: { parent } }),
      ],
      "lease-destroy-graph",
      { leaseDuration: LEASE },
    );
    await runtime.run("deploy");

    await expect(runtime.destroy("destroy")).resolves.toMatchObject({
      status: "suspended",
    });
    await sleep(PAST_RETRY_MS);
    await expect(runtime.destroy("destroy")).rejects.toMatchObject({
      name: "DeploymentHoldLostError",
    });
    // The delete of the taker was in flight when the hold was lost, and
    // finished. The retry of the waiter found the hold lost, and the parent's
    // delete never started.
    expect([...deleted].sort()).toEqual(["taker", "waiter"]);
    expect(await runtime.state.get("taker")).toBeUndefined();
    expect(await runtime.state.get("waiter")).toBeDefined();
    expect(await runtime.state.get("parent")).toBeDefined();
    expect(await readHolder(runtime, "lease-destroy-graph")).toBe("other");
    runtime.close();
  });

  it("acquires a hold in the format before leases without waiting", async () => {
    const { Resource, create } = defineCounted("test/durable/lease-old");
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime([new Resource("held")], "lease-old", {
      emit: (event) => void events.push(event),
    });
    await holdOf(runtime, "lease-old").update(() => ({
      holder: "crashed-before-leases",
    }));

    await expect(runtime.run("new")).resolves.toMatchObject({
      status: "completed",
    });
    expect(create).toHaveBeenCalledOnce();
    expect(events.map((event) => event.event)).not.toContain(
      "reconciler.hold.waiting",
    );
    runtime.close();
  });

  it("renews the lease while the execution is suspended in a delay", async () => {
    let attempts = 0;
    const Pending = resource({
      type: "test/durable/lease-delay",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => {
          attempts += 1;
          if (attempts === 1) {
            throw new ResourceOperationPendingError("not ready", {
              retryAfterMs: 400,
            });
          }
        },
        delete: async () => undefined,
      });
    const runtime = createRuntime([new Pending("pending")], "lease-delay", {
      leaseDuration: 200,
      renewInterval: 20,
    });

    await expect(runtime.run("delayed")).resolves.toMatchObject({
      status: "suspended",
    });
    const expiresAt = async () => {
      const { holder } = (await holdOf(runtime, "lease-delay").get()).state;
      return (holder as { expiresAt: number }).expiresAt;
    };
    const before = await expiresAt();
    await sleep(250);
    expect(await expiresAt()).toBeGreaterThan(before);
    expect(await expiresAt()).toBeGreaterThan(Date.now());

    await sleep(200);
    await runtime.run("delayed");
    expect(attempts).toBe(2);
    expect(await readHolder(runtime, "lease-delay")).toBeNull();
    runtime.close();
  });
});

describe("deployment scoping", () => {
  it("scopes store listing to the exact deployment despite prefix-like IDs", async () => {
    const database = createSqliteDb({ path: ":memory:" });
    const storeClient = new SqliteRuntime(database).stores;
    const app = new durable.DurableStateBackend(storeClient, "app");
    const appBlue = new durable.DurableStateBackend(storeClient, "app:blue");

    await seedResourceState(storeClient, app.storeId("site"), "site");
    await seedResourceState(storeClient, appBlue.storeId("site"), "blue-site");

    // A deployment named "app:blue" falls inside a naive "app:" prefix scan;
    // encoding the deployment id is what keeps the two listings disjoint.
    expect((await app.values()).map((node) => node.id)).toEqual(["site"]);
    expect((await appBlue.values()).map((node) => node.id)).toEqual([
      "blue-site",
    ]);
    expect(await app.get("site")).toMatchObject({ id: "site" });
    expect(await appBlue.get("site")).toMatchObject({ id: "blue-site" });
    database.close();
  });
});

describe("orphan deletion", () => {
  it("deletes orphaned resources through the registry on a later deployment", async () => {
    const deleteSpy = vi.fn(async () => undefined);
    const OrphanResource = resource({
      type: "test/durable/orphan",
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
      resource({ type: type as ResourceType, provider: "test" })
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
    const Node = resource({ type: type as ResourceType, provider: "test" })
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

describe("rejectChange", () => {
  function defineGuarded(calls: string[]) {
    return resource<{
      Key: { name: string };
      CreateParams: { name: string; keep: boolean };
      UpdateParams: { keep: boolean };
      ReadResult: {};
    }>({ type: "test/durable/guarded", provider: "test" })
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          immutable: true,
          value: v.string(),
        },
        keep: {
          presence: "required",
          propertyType: "param",
          value: v.boolean(),
        },
      })
      .defineOperations({
        create: async (params) => void calls.push(`create ${params.name}`),
        update: async (key) => void calls.push(`update ${key.name}`),
        delete: async (key) => void calls.push(`delete ${key.name}`),
        rejectChange: (previous, desired) =>
          previous.keep && desired?.keep !== true
            ? `${previous.name} is kept`
            : undefined,
      });
  }

  it("fails deploy before any change, for a resource in code or an orphan", async () => {
    const calls: string[] = [];
    const Guarded = defineGuarded(calls);
    const resources: BaseResource[] = [
      new Guarded("a", { config: { name: "a", keep: false } }),
      new Guarded("b", { config: { name: "b", keep: true } }),
    ];
    const runtime = createRuntime(resources, "reject-change", {
      registry: createResourceRegistry([Guarded]),
    });
    await runtime.run("deploy-1");
    calls.length = 0;

    resources[0] = new Guarded("a", { config: { name: "a", keep: true } });
    resources[1] = new Guarded("b", { config: { name: "b", keep: false } });
    await expect(runtime.run("deploy-2")).rejects.toThrow("b: b is kept");

    resources.splice(1);
    await expect(runtime.run("deploy-3")).rejects.toThrow("b: b is kept");
    expect(calls).toEqual([]);
    runtime.close();
  });

  it("reads consent from state, so a delete needs a deploy of the consent first", async () => {
    const calls: string[] = [];
    const Protected = resource<{
      Key: { name: string };
      CreateParams: { name: string; protect?: boolean };
      UpdateParams: { protect?: boolean };
      ReadResult: {};
    }>({ type: "test/durable/protected", provider: "test" })
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          immutable: true,
          value: v.string(),
        },
        protect: {
          presence: "optional",
          propertyType: "param",
          value: v.boolean(),
        },
      })
      .defineOperations({
        create: async (params) => void calls.push(`create ${params.name}`),
        update: async (key) => void calls.push(`update ${key.name}`),
        delete: async (key) => void calls.push(`delete ${key.name}`),
        rejectChange: (previous, desired) =>
          previous.protect !== false && !desired
            ? `${previous.name} is protected`
            : undefined,
      });
    const resources: BaseResource[] = [
      new Protected("a", { config: { name: "a" } }),
    ];
    const runtime = createRuntime(resources, "consent-in-state", {
      registry: createResourceRegistry([Protected]),
    });
    await runtime.run("deploy-1");

    resources.splice(0);
    await expect(runtime.run("deploy-2")).rejects.toThrow("a: a is protected");

    resources.push(
      new Protected("a", { config: { name: "a", protect: false } }),
    );
    await runtime.run("deploy-3");

    resources.splice(0);
    await runtime.run("deploy-4");
    expect(calls).toEqual(["create a", "update a", "delete a"]);
    runtime.close();
  });

  it("doesn't check an orphan that the sweep keeps for an orphan with no class", async () => {
    const calls: string[] = [];
    const Guarded = defineGuarded(calls);
    const Holder = resource({
      type: "test/durable/guarded-holder" as ResourceType,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        delete: async () => undefined,
      });
    const guarded = new Guarded("a", { config: { name: "a", keep: true } });
    const resources: BaseResource[] = [
      guarded,
      new Holder("holder", { dependencies: { guarded } }),
    ];
    const runtime = createRuntime(resources, "reject-change-kept", {
      registry: createResourceRegistry([Guarded]),
    });
    await runtime.run("deploy-1");

    resources.splice(0);
    await createPlan({
      app: "app",
      stage: "test",
      resources,
      state: runtime.state,
      registry: createResourceRegistry([Guarded]),
    });
    await runtime.run("deploy-2");
    expect(calls).toEqual(["create a"]);
    expect((await runtime.state.values()).map((node) => node.id)).toEqual(
      expect.arrayContaining(["a", "holder"]),
    );
    runtime.close();
  });

  it("fails deploy before a cascade deletes a dependent whose replacement it rejects", async () => {
    const calls: string[] = [];
    const name = {
      presence: "required",
      propertyType: "param",
      primaryKey: true,
      immutable: true,
      value: v.string(),
    } as const;
    const Parent = resource<{
      Key: { name: string };
      CreateParams: { name: string; region: string };
      UpdateParams: {};
      ReadResult: {};
    }>({ type: "test/durable/guarded-parent", provider: "test" })
      .defineSchema({
        name,
        region: {
          presence: "required",
          propertyType: "param",
          immutable: true,
          value: v.string(),
        },
      })
      .defineOperations({
        create: async (params) => void calls.push(`create ${params.name}`),
        delete: async (key) => void calls.push(`delete ${key.name}`),
      });
    const Child = resource<{
      Key: { name: string };
      CreateParams: { name: string; parent: string };
      UpdateParams: { parent: string };
      ReadResult: {};
    }>({
      type: "test/durable/guarded-child",
      provider: "test",
      blocksDeleteOf: [Parent.type],
    })
      .defineSchema({
        name,
        parent: {
          presence: "required",
          propertyType: "param",
          value: v.string(),
        },
      })
      .defineOperations({
        create: async (params) => void calls.push(`create ${params.name}`),
        update: async (key) => void calls.push(`update ${key.name}`),
        delete: async (key) => void calls.push(`delete ${key.name}`),
        rejectChange: (previous, _desired, { replace }) =>
          replace ? `${previous.name} would be replaced` : undefined,
      })
      .requireDependencies<{ parent: BaseResource }>()
      .deriveParams(({ deps }) => ({
        parent: (deps.parent.output as { name: string }).name,
      }));
    const declare = (region: string) => {
      const parent = new Parent("parent", { config: { name: "p", region } });
      return [
        parent,
        new Child("child", { config: { name: "c" }, dependencies: { parent } }),
      ];
    };
    const resources: BaseResource[] = declare("eu");
    const runtime = createRuntime(resources, "reject-cascade");
    await runtime.run("deploy-1");
    calls.length = 0;

    resources.splice(0, 2, ...declare("us"));
    await expect(runtime.run("deploy-2")).rejects.toThrow(
      "child: c would be replaced",
    );
    expect(calls).toEqual([]);
    runtime.close();
  });
});

// Rewrites a record as an earlier version wrote it, with no edges. Written
// to SQLite directly, as the store client would validate it against the
// current schema.
function removeEdges(runtime: ReturnType<typeof createRuntime>, id: string) {
  const where = {
    $storeName: durable.resourceStateStore.name,
    $storeId: runtime.state.storeId(id),
  };
  const row = runtime.database
    .query(
      "SELECT state FROM stores WHERE store_name = $storeName AND store_id = $storeId",
    )
    .get(where) as { state: string };
  const { dependsOn: _, ...record } = JSON.parse(row.state);
  runtime.database
    .query(
      "UPDATE stores SET state = $state WHERE store_name = $storeName AND store_id = $storeId",
    )
    .run({ ...where, $state: JSON.stringify(record) });
}

describe("a resource whose state record has another type", () => {
  function defineTyped(type: string, calls: string[]) {
    return resource({ type: type as ResourceType, provider: "test" })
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

describe("dependency edges in state", () => {
  function defineRecorded(type: string, deleted: string[]) {
    return resource({ type: type as ResourceType, provider: "test" })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        delete: async () => void deleted.push(type),
      });
  }

  it("records each resource's dependencies, sorted", async () => {
    const Recorded = defineRecorded("test/durable/recorded", []);
    const zip = new Recorded("zip");
    const role = new Recorded("role");
    const fn = new Recorded("fn", { dependencies: { zip, role, again: role } });
    const runtime = createRuntime([zip, role, fn], "edges-recorded");

    await runtime.run("deploy-1");

    expect(await runtime.state.get("fn")).toMatchObject({
      dependsOn: ["role", "zip"],
    });
    expect(await runtime.state.get("role")).toMatchObject({ dependsOn: [] });
    runtime.close();
  });

  it("rewrites only the edges of a resource whose edges changed", async () => {
    const updateSpy = vi.fn(async () => undefined);
    const Recorded = resource({
      type: "test/durable/rewired",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        update: updateSpy,
        delete: async () => undefined,
      });
    const first = new Recorded("first");
    const second = new Recorded("second");
    const resources: BaseResource[] = [
      first,
      second,
      new Recorded("dependent", { dependencies: { first } }),
    ];
    const runtime = createRuntime(resources, "edges-rewritten");

    await runtime.run("deploy-1");
    const before = await runtime.state.get("dependent");

    resources[2] = new Recorded("dependent", { dependencies: { second } });
    await runtime.run("deploy-2");
    const after = await runtime.state.get("dependent");

    expect(updateSpy).not.toHaveBeenCalled();
    expect(after).toEqual({
      ...before,
      version: before!.version + 1,
      dependsOn: ["second"],
    });
    runtime.close();
  });

  it("rewrites the provider package of a resource whose class moved package", async () => {
    const updateSpy = vi.fn(async () => undefined);
    const define = (provider: string) =>
      resource({ type: "test/durable/moved", provider })
        .defineSchema({})
        .defineOperations({
          create: async () => undefined,
          update: updateSpy,
          delete: async () => undefined,
        });
    const resources: BaseResource[] = [new (define("@acme/old"))("moved")];
    const runtime = createRuntime(resources, "provider-rewritten");

    await runtime.run("deploy-1");
    resources[0] = new (define("@acme/new"))("moved");
    await runtime.run("deploy-2");

    expect(updateSpy).not.toHaveBeenCalled();
    expect(await runtime.state.get("moved")).toMatchObject({
      provider: "@acme/new",
      version: 3,
    });
    runtime.close();
  });

  it("leaves a record whose edges are unchanged as it is", async () => {
    const Recorded = defineRecorded("test/durable/unchanged", []);
    const role = new Recorded("role");
    const fn = new Recorded("fn", { dependencies: { role } });
    const runtime = createRuntime([role, fn], "edges-unchanged");

    await runtime.run("deploy-1");
    await runtime.run("deploy-2");

    expect(await runtime.state.get("fn")).toMatchObject({ version: 2 });
    runtime.close();
  });

  it("does not rewrite edges in a dry run", async () => {
    const Recorded = defineRecorded("test/durable/dry-edges", []);
    const role = new Recorded("role");
    const resources: BaseResource[] = [role, new Recorded("fn")];
    const options: { dryRun?: boolean } = {};
    const runtime = createRuntime(resources, "edges-dry-run", options);

    await runtime.run("deploy-1");
    resources[1] = new Recorded("fn", { dependencies: { role } });
    options.dryRun = true;
    await runtime.run("deploy-2");

    expect(await runtime.state.get("fn")).toMatchObject({
      version: 2,
      dependsOn: [],
    });
    runtime.close();
  });

  it("writes the edges of a record that predates them on the next deploy", async () => {
    const Recorded = defineRecorded("test/durable/legacy-edges", []);
    const role = new Recorded("role");
    const fn = new Recorded("fn", { dependencies: { role } });
    const runtime = createRuntime([role, fn], "edges-legacy");

    await runtime.run("deploy-1");
    removeEdges(runtime, "fn");
    expect(await runtime.state.get("fn")).not.toHaveProperty("dependsOn");

    await runtime.run("deploy-2");

    expect(await runtime.state.get("fn")).toMatchObject({
      dependsOn: ["role"],
    });
    runtime.close();
  });

  it("deletes orphans in reverse dependency order, whatever order state lists them in", async () => {
    const deleted: string[] = [];
    const Role = defineRecorded("test/durable/role", deleted);
    const Attachment = defineRecorded("test/durable/attachment", deleted);
    const Fn = defineRecorded("test/durable/fn", deleted);
    const LogGroup = defineRecorded("test/durable/log-group", deleted);
    // State lists records by ID, so the role comes before what depends on it.
    const role = new Role("a-role");
    const fn = new Fn("b-fn", { dependencies: { role } });
    const resources: BaseResource[] = [
      role,
      new Attachment("c-attachment", { dependencies: { role } }),
      fn,
      new LogGroup("d-log-group", { dependencies: { fn } }),
    ];
    const runtime = createRuntime(resources, "orphan-order", {
      registry: createResourceRegistry([Role, Attachment, Fn, LogGroup]),
    });

    await runtime.run("deploy-1");
    resources.length = 0;
    await runtime.run("deploy-2");

    // The attachment does not depend on the function or the log group, so
    // its delete runs alongside theirs.
    const position = (type: string) => deleted.indexOf(`test/durable/${type}`);
    expect(deleted).toHaveLength(4);
    expect(position("log-group")).toBeLessThan(position("fn"));
    expect(position("fn")).toBeLessThan(position("role"));
    expect(position("attachment")).toBeLessThan(position("role"));
    expect(await runtime.state.values()).toHaveLength(0);
    runtime.close();
  });

  it("ignores an edge to a resource that is no longer in state", async () => {
    const deleted: string[] = [];
    const Role = defineRecorded("test/durable/lost-role", deleted);
    const Fn = defineRecorded("test/durable/lost-fn", deleted);
    const role = new Role("role");
    const resources: BaseResource[] = [
      role,
      new Fn("fn", { dependencies: { role } }),
    ];
    const runtime = createRuntime(resources, "orphan-lost-edge", {
      registry: createResourceRegistry([Role, Fn]),
    });

    await runtime.run("deploy-1");
    await runtime.storeClient.deleteStore({
      definition: durable.resourceStateStore,
      id: runtime.state.storeId("role"),
    });
    resources.length = 0;
    await runtime.run("deploy-2");

    expect(deleted).toEqual(["test/durable/lost-fn"]);
    expect(await runtime.state.values()).toHaveLength(0);
    runtime.close();
  });

  it("keeps the dependencies of an orphan it cannot delete, and names them", async () => {
    const deleted: string[] = [];
    const events: ReconcilerEvent[] = [];
    const Role = defineRecorded("test/durable/kept-role", deleted);
    const Fn = defineRecorded("test/durable/kept-fn", deleted);
    const Unregistered = defineRecorded("test/durable/unregistered", deleted);
    const Other = defineRecorded("test/durable/other", deleted);
    const role = new Role("role");
    const fn = new Fn("fn", { dependencies: { role } });
    const resources: BaseResource[] = [
      role,
      fn,
      new Unregistered("attachment", { dependencies: { fn } }),
      new Other("other"),
    ];
    const runtime = createRuntime(resources, "orphan-kept", {
      registry: createResourceRegistry([Role, Fn, Other]),
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    resources.length = 0;
    await runtime.run("deploy-2");

    expect(deleted).toEqual(["test/durable/other"]);
    expect(
      events.filter(
        (event) => event.event === "reconciler.orphan-deletion.skipped",
      ),
    ).toEqual([
      expect.objectContaining({
        resourceId: "attachment",
        keptDependencies: ["fn", "role"],
      }),
    ]);
    expect((await runtime.state.values()).map((node) => node.id)).toEqual(
      expect.arrayContaining(["attachment", "fn", "role"]),
    );
    runtime.close();
  });

  // The sweep takes the records of a cycle in storage order, so the order
  // puts each member before the other in one of the cases.
  it.each([
    { missing: "a", other: "b" },
    { missing: "b", other: "a" },
  ])(
    "keeps the dependencies of an orphan it cannot delete that is in a cycle, when $missing has no class",
    async ({ missing, other }) => {
      const use = (id: string) => ({ id, key: false });
      const code = [
        { id: "tail", type: "Tail", deps: [] },
        { id: "a", type: "A", deps: [use("b"), use("tail")] },
        { id: "b", type: "B", deps: [use("a"), use("tail")] },
        { id: "free", type: "Free", deps: [] },
        { id: "user", type: "Free", deps: [use("a")] },
      ];
      for (const command of ["deploy", "destroy"] as const) {
        const world = defineWorld({
          A: { blocks: [] },
          B: { blocks: [] },
          Tail: { blocks: [] },
          Free: { blocks: [] },
        });
        const runtime = createCredentialsRuntime({ registry: world.registry });
        await runtime.deploy("old", world.declare(code, {}));
        world.registry.delete(
          `test/apply-graph/${missing.toUpperCase()}` as ResourceType,
        );
        await runtime[command]("remove", []);

        expect([...world.live.keys()].sort()).toEqual(["a", "b", "tail"]);
        expect(
          (await runtime.state.values()).map((node) => node.id).sort(),
        ).toEqual(["a", "b", "tail"]);
        expect(
          runtime.events.filter(
            (event) => event.event === "reconciler.orphan-deletion.skipped",
          ),
        ).toEqual([
          expect.objectContaining({
            resourceId: missing,
            keptDependencies: [other, "tail"],
          }),
        ]);
        runtime.close();
      }
    },
  );

  it("names a shared dependency in the warning of every orphan that keeps it", async () => {
    const deleted: string[] = [];
    const events: ReconcilerEvent[] = [];
    const Role = defineRecorded("test/durable/shared-role", deleted);
    const Unregistered = defineRecorded("test/durable/shared-skip", deleted);
    const role = new Role("role");
    const resources: BaseResource[] = [
      role,
      new Unregistered("first", { dependencies: { role } }),
      new Unregistered("second", { dependencies: { role } }),
    ];
    const runtime = createRuntime(resources, "orphan-shared-kept", {
      registry: createResourceRegistry([Role]),
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    resources.length = 0;
    await runtime.run("deploy-2");

    expect(deleted).toEqual([]);
    expect(
      events.filter(
        (event) => event.event === "reconciler.orphan-deletion.skipped",
      ),
    ).toEqual([
      expect.objectContaining({
        resourceId: "first",
        keptDependencies: ["role"],
      }),
      expect.objectContaining({
        resourceId: "second",
        keptDependencies: ["role"],
      }),
    ]);
    runtime.close();
  });

  it("warns for an unregistered orphan that another skipped orphan keeps", async () => {
    const events: ReconcilerEvent[] = [];
    const Unregistered = defineRecorded("test/durable/chained-skip", []);
    const inner = new Unregistered("inner");
    const resources: BaseResource[] = [
      inner,
      new Unregistered("outer", { dependencies: { inner } }),
    ];
    const runtime = createRuntime(resources, "orphan-chained-kept", {
      registry: createResourceRegistry([]),
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    resources.length = 0;
    await runtime.run("deploy-2");

    expect(
      events.filter(
        (event) => event.event === "reconciler.orphan-deletion.skipped",
      ),
    ).toEqual([
      expect.objectContaining({
        resourceId: "outer",
        keptDependencies: ["inner"],
      }),
      expect.objectContaining({ resourceId: "inner", keptDependencies: [] }),
    ]);
    runtime.close();
  });

  it("destroys an orphan before the desired resource it depends on", async () => {
    const deleted: string[] = [];
    const Role = defineRecorded("test/durable/destroy-role", deleted);
    const Attachment = defineRecorded(
      "test/durable/destroy-attachment",
      deleted,
    );
    const role = new Role("role");
    const resources: BaseResource[] = [
      role,
      new Attachment("attachment", { dependencies: { role } }),
    ];
    const runtime = createRuntime(resources, "destroy-orphan-first", {
      registry: createResourceRegistry([Role, Attachment]),
    });

    await runtime.run("deploy-1");
    resources.length = 1;
    await runtime.destroy("destroy-1");

    expect(deleted).toEqual([
      "test/durable/destroy-attachment",
      "test/durable/destroy-role",
    ]);
    expect(await runtime.state.values()).toHaveLength(0);
    runtime.close();
  });

  it("keeps the desired resources an unregistered orphan depends on through destroy", async () => {
    const deleted: string[] = [];
    const events: ReconcilerEvent[] = [];
    const Policy = defineRecorded("test/durable/kept-policy", deleted);
    const Role = defineRecorded("test/durable/kept-desired-role", deleted);
    const Fn = defineRecorded("test/durable/kept-desired-fn", deleted);
    const Unregistered = defineRecorded(
      "test/durable/kept-attachment",
      deleted,
    );
    const policy = new Policy("policy");
    const role = new Role("role", { dependencies: { policy } });
    const resources: BaseResource[] = [
      policy,
      role,
      new Fn("fn", { dependencies: { role } }),
      new Unregistered("attachment", { dependencies: { role } }),
    ];
    const runtime = createRuntime(resources, "destroy-kept-desired", {
      registry: createResourceRegistry([Policy, Role, Fn]),
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    resources.length = 3;
    await runtime.destroy("destroy-1");

    expect(deleted).toEqual(["test/durable/kept-desired-fn"]);
    expect(
      events.filter(
        (event) => event.event === "reconciler.orphan-deletion.skipped",
      ),
    ).toEqual([
      expect.objectContaining({
        workflow: "destroy",
        resourceId: "attachment",
        keptDependencies: ["policy", "role"],
      }),
    ]);
    expect(
      (await runtime.state.values()).map((node) => node.id).sort(),
    ).toEqual(["attachment", "policy", "role"]);
    runtime.close();
  });

  it("names only orphans as kept in deploy, which deletes no desired resource", async () => {
    const events: ReconcilerEvent[] = [];
    const Role = defineRecorded("test/durable/deploy-desired-role", []);
    const Unregistered = defineRecorded("test/durable/deploy-attachment", []);
    const role = new Role("role");
    const resources: BaseResource[] = [
      role,
      new Unregistered("attachment", { dependencies: { role } }),
    ];
    const runtime = createRuntime(resources, "deploy-kept-desired", {
      registry: createResourceRegistry([Role]),
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    resources.length = 1;
    await runtime.run("deploy-2");

    expect(
      events.filter(
        (event) => event.event === "reconciler.orphan-deletion.skipped",
      ),
    ).toEqual([
      expect.objectContaining({
        workflow: "deploy",
        resourceId: "attachment",
        keptDependencies: [],
      }),
    ]);
    runtime.close();
  });
});

describe("state from before groups had stable IDs", () => {
  const LegacyResource = resource({
    type: "test/durable/legacy-group",
    provider: "test",
  })
    // Cast: a resource declared without API types constrains every schema
    // key to be a key of an `any` API schema, which no named key satisfies.
    .defineSchema({
      name: { presence: "required", propertyType: "param", value: v.string() },
    } as any)
    .defineOperations({
      create: async () => undefined,
      update: async () => undefined,
      delete: async () => undefined,
    });

  // Writes the record as an earlier version did, with a positional groupId
  // and groupType and no group. Written to SQLite directly, as the store
  // client would validate it against the current schema.
  function writeLegacyRecord(
    runtime: ReturnType<typeof createRuntime>,
    id: string,
  ) {
    const storeId = runtime.state.storeId(id);
    const row = runtime.database
      .query(
        "SELECT state FROM stores WHERE store_name = $storeName AND store_id = $storeId",
      )
      .get({
        $storeName: durable.resourceStateStore.name,
        $storeId: storeId,
      }) as { state: string };
    const { group: _, ...record } = JSON.parse(row.state);
    runtime.database
      .query(
        "UPDATE stores SET state = $state WHERE store_name = $storeName AND store_id = $storeId",
      )
      .run({
        $state: JSON.stringify({ ...record, groupId: 0, groupType: "Legacy" }),
        $storeName: durable.resourceStateStore.name,
        $storeId: storeId,
      });
  }

  function groupedResource(name: string) {
    const legacy = new LegacyResource("legacy", { config: { name } });
    legacy.group = { type: "Legacy", id: "legacy-group", parents: [] };
    return legacy;
  }

  it("rewrites the record with the group when the resource is next updated", async () => {
    const resources: BaseResource[] = [groupedResource("before")];
    const runtime = createRuntime(resources, "legacy-group-update");

    await runtime.run("deploy-1");
    writeLegacyRecord(runtime, "legacy");
    expect(await runtime.state.get("legacy")).toMatchObject({
      groupId: 0,
      groupType: "Legacy",
    });

    resources[0] = groupedResource("after");
    await runtime.run("deploy-2");

    const node = await runtime.state.get("legacy");
    expect(node).toMatchObject({
      group: { type: "Legacy", id: "legacy-group", parents: [] },
      params: { name: "after" },
    });
    expect(node).not.toHaveProperty("groupId");
    expect(node).not.toHaveProperty("groupType");
    runtime.close();
  });

  it("destroys a resource whose record predates stable group IDs", async () => {
    const runtime = createRuntime(
      [groupedResource("before")],
      "legacy-group-destroy",
    );

    await runtime.run("deploy-1");
    writeLegacyRecord(runtime, "legacy");
    await runtime.destroy("destroy-1");

    expect(await runtime.state.values()).toHaveLength(0);
    runtime.close();
  });
});

describe("moving a resource between groups", () => {
  const create = vi.fn(async () => undefined);
  const update = vi.fn(async () => undefined);
  const remove = vi.fn(async () => undefined);
  const MovedResource = resource({
    type: "test/durable/moved",
    provider: "test",
  })
    // Cast: see LegacyResource.
    .defineSchema({
      name: { presence: "required", propertyType: "param", value: v.string() },
    } as any)
    .defineOperations({ create, update, delete: remove });

  function moved(group: ResourceGroupRef | null) {
    const instance = new MovedResource("moved", { config: { name: "same" } });
    instance.group = group;
    return instance;
  }

  it("rewrites the group in the record without replacing the resource", async () => {
    const resources: BaseResource[] = [moved(null)];
    const runtime = createRuntime(resources, "moved-group");

    await runtime.run("deploy-1");
    expect(await runtime.state.get("moved")).toMatchObject({ group: null });
    create.mockClear();

    const group = { type: "Moved", id: "moved-group", parents: [] };
    resources[0] = moved(group);
    await runtime.run("deploy-2");
    expect(await runtime.state.get("moved")).toMatchObject({
      group,
      lastOperation: "create",
    });

    resources[0] = moved(null);
    await runtime.run("deploy-3");
    expect(await runtime.state.get("moved")).toMatchObject({ group: null });

    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    runtime.close();
  });

  it("rewrites the record without calling the provider when the group's ancestry changes", async () => {
    const group = { type: "Moved", id: "moved-group", parents: [] };
    const resources: BaseResource[] = [moved(group)];
    const runtime = createRuntime(resources, "moved-ancestry");

    await runtime.run("deploy-1");
    create.mockClear();

    const nested = {
      ...group,
      parents: [
        { type: "Outer", id: "outer" },
        { type: "Middle", id: "middle" },
      ],
    };
    resources[0] = moved(nested);
    await runtime.run("deploy-2");
    const node = await runtime.state.get("moved");
    expect(node).toMatchObject({ lastOperation: "create" });
    expect(node?.group).toEqual(nested);

    // The same groups, with the parents in another order.
    const reordered = { ...group, parents: [...nested.parents].reverse() };
    resources[0] = moved(reordered);
    await runtime.run("deploy-3");
    expect((await runtime.state.get("moved"))?.group).toEqual(reordered);

    resources[0] = moved(group);
    await runtime.run("deploy-4");
    expect((await runtime.state.get("moved"))?.group).toEqual(group);

    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    runtime.close();
  });
});

describe("drift detection and repair", () => {
  it("emits drift detection and repairs remote drift with update", async () => {
    let remote = { name: "expected" };
    const updateSpy = vi.fn(async () => {
      remote = { name: "expected" };
    });
    const DriftResource = resource({
      type: "test/durable/drift",
      provider: "test",
    })
      // Cast: a resource declared without API types constrains every schema
      // key to be a key of an `any` API schema, which no named key satisfies.
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async () => undefined,
        read: async () => remote,
        update: updateSpy,
        delete: async () => undefined,
      });
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(
      [new DriftResource("drifted", { config: { name: "expected" } })],
      "drift-repair",
      { driftDetection: true, emit: (event) => void events.push(event) },
    );

    await runtime.run("deploy-1");
    remote = { name: "drifted" };
    await runtime.run("deploy-2");

    expect(updateSpy).toHaveBeenCalledOnce();
    expect(
      events.find((event) => event.event === "reconciler.drift.detected"),
    ).toMatchObject({ resourceId: "drifted", diff: { name: "expected" } });
    expect(
      events.filter(
        (event) =>
          event.event === "reconciler.deploy.decision" &&
          event.decision === "drift-update",
      ),
    ).toHaveLength(1);
    runtime.close();
  });

  it("trusts a noop for a resource with no read instead of reading during drift detection", async () => {
    const ReadlessResource = resource({
      type: "test/durable/readless",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        update: async () => undefined,
        delete: async () => undefined,
      });
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(
      [new ReadlessResource("readless")],
      "readless-drift",
      { driftDetection: true, emit: (event) => void events.push(event) },
    );

    await runtime.run("deploy-1");
    events.length = 0;
    await runtime.run("deploy-2");

    // With nothing to read, the drift read would only replay persisted output
    // through read skip/success lifecycle events a plan never emits.
    expect(
      events.filter(
        (event) =>
          event.event === "reconciler.operation.lifecycle" &&
          event.operation === "read",
      ),
    ).toEqual([]);
    expect(
      events.find((event) => event.event === "reconciler.deploy.decision"),
    ).toMatchObject({ resourceId: "readless", decision: "noop" });
    runtime.close();
  });

  it("reads the remote during a dry run rather than reporting false drift", async () => {
    const remote = { name: "expected" };
    const read = vi.fn(async () => remote);
    const DryRunDriftResource = resource({
      type: "test/durable/dry-run-drift",
      provider: "test",
    })
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async () => undefined,
        read,
        update: async () => undefined,
        delete: async () => undefined,
      });
    const events: ReconcilerEvent[] = [];
    const options = {
      driftDetection: true,
      dryRun: false,
      emit: (event: ReconcilerEvent) => void events.push(event),
    };
    const runtime = createRuntime(
      [new DryRunDriftResource("steady", { config: { name: "expected" } })],
      "dry-run-drift",
      options,
    );

    await runtime.run("deploy-1");
    const readsAfterDeploy = read.mock.calls.length;

    options.dryRun = true;
    events.length = 0;
    await runtime.run("dry-run");

    // Suppressing the drift read under dryRun would leave decideAction
    // diffing an empty read against the desired params, which reports every
    // param as drift; skipping it entirely would make a dry run unable to
    // report the drift it exists to report.
    expect(read.mock.calls.length).toBeGreaterThan(readsAfterDeploy);
    expect(
      events.filter((event) => event.event === "reconciler.drift.detected"),
    ).toEqual([]);
    expect(
      events.find((event) => event.event === "reconciler.deploy.decision"),
    ).toMatchObject({ resourceId: "steady", decision: "noop" });
    runtime.close();
  });
});

describe("replacement", () => {
  /** A role-like resource whose path cannot change after creation. */
  function defineReplaceable(
    type: ResourceType,
    calls: string[],
    opts: { update?: boolean; read?: () => Promise<object> } = {},
  ) {
    return (
      resource({ type, provider: "test" })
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
      resource({ type, provider: "test", replaceCreatesFirst: true })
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

describe("replacement with dependents", () => {
  /**
   * Resources named by a key, as AWS names a bus and its rules. A resource
   * cannot be deleted while a resource of a type that blocks its delete names
   * it as its parent, as AWS refuses to delete a bus that has rules. A
   * permission, or a function with the bus name in its env, does not block
   * the delete of its parent.
   */
  function defineWorld() {
    const calls: string[] = [];
    const live = new Map<string, { parent?: string; blocks: boolean }>();
    const failCreate = new Set<string>();
    const operations = (blocks: boolean) => ({
      create: async (params: any) => {
        if (failCreate.has(params.name)) {
          throw new Error(`create ${params.name} rejected`);
        }
        if (params.parent && !live.has(params.parent)) {
          throw new Error(`${params.parent} does not exist`);
        }
        calls.push(`create:${params.name}`);
        live.set(params.name, { parent: params.parent, blocks });
      },
      update: async (_key: any, _patch: any, params: any) => {
        calls.push(`update:${params.name}`);
        live.set(params.name, { parent: params.parent, blocks });
      },
      delete: async (_key: any, state: any) => {
        const blockers = [...live].filter(
          ([, user]) => user.blocks && user.parent === state.name,
        );
        if (blockers.length > 0) {
          throw new Error(`${state.name} can't be deleted since it is in use`);
        }
        calls.push(`delete:${state.name}`);
        live.delete(state.name);
      },
    });
    const name = {
      presence: "required",
      propertyType: "param",
      primaryKey: true,
      value: v.string(),
    };
    // Cast: a resource declared without API types constrains every schema
    // key to be a key of an `any` API schema, which no named key satisfies.
    const Bus = resource({ type: "test/durable/world-bus", provider: "test" })
      .defineSchema({ name } as any)
      .defineOperations(operations(false) as any);
    // The parent can be updated, so a child is replaced only because deploy
    // deletes it before its parent.
    const defineChild = (
      type: `${string}/${string}/${string}`,
      blocksDeleteOf?: `${string}/${string}/${string}`[],
    ) =>
      resource({ type, provider: "test", blocksDeleteOf })
        .defineSchema({
          name,
          parent: {
            presence: "required",
            propertyType: "param",
            value: v.string(),
          },
        } as any)
        .defineOperations(operations(Boolean(blocksDeleteOf)) as any)
        .requireDependencies<{ parent: BaseResource }>()
        .deriveParams(({ deps }) => ({
          parent: (deps.parent.output as any).name,
        }));
    const Rule = defineChild("test/durable/world-rule", [Bus.type]);
    const Target = defineChild("test/durable/world-target", [Rule.type]);
    const Permission = defineChild("test/durable/world-permission");
    // A rule of a type that only an orphan has, so that deploy has no class
    // for it.
    const Stray = defineChild("test/durable/world-stray", [Bus.type]);
    // A mapping on a function, which does not block the delete of the
    // function.
    const Mapping = defineChild("test/durable/world-mapping");
    return {
      calls,
      live,
      failCreate,
      Bus,
      Rule,
      Target,
      Permission,
      Stray,
      Mapping,
    };
  }

  /** A bus, a rule on it, a permission on the rule, and a function with the bus name in its env. */
  function declare(
    world: ReturnType<typeof defineWorld>,
    busName: string,
    extra: (bus: BaseResource, rule: BaseResource) => BaseResource[] = () => [],
    ruleName = "rule",
  ) {
    const bus = new world.Bus("bus", { config: { name: busName } as any });
    const rule = new world.Rule("rule", {
      config: { name: ruleName } as any,
      dependencies: { parent: bus },
    });
    const permission = new world.Permission("permission", {
      config: { name: "permission" } as any,
      dependencies: { parent: rule },
    });
    const fn = new world.Permission("fn", {
      config: { name: "fn" } as any,
      dependencies: { parent: bus },
    });
    return [bus, rule, permission, fn, ...extra(bus, rule)];
  }

  const decisions = (events: ReconcilerEvent[]) =>
    Object.fromEntries(
      events
        .filter((event) => event.event === "reconciler.deploy.decision")
        .map((event: any) => [event.resourceId, event.decision]),
    );

  it("deletes the dependents that block the delete first, and creates them again after the replacement", async () => {
    const world = defineWorld();
    const resources = declare(world, "orders");
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(resources, "replace-dependents", {
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declare(world, "shop"));
    world.calls.length = 0;
    events.length = 0;
    await runtime.run("deploy-2");

    // The rule has the same name, so the permission is unchanged. The
    // function is updated in place.
    expect(world.calls).toEqual([
      "delete:rule",
      "delete:orders",
      "create:shop",
      "update:fn",
      "create:rule",
    ]);
    expect(decisions(events)).toEqual({
      bus: "replace",
      rule: "create",
      permission: "noop",
      fn: "update",
    });
    expect(await runtime.state.get("rule")).toMatchObject({
      params: { name: "rule", parent: "shop" },
      dependsOn: ["bus"],
    });
    expect(
      events.filter(
        (event) =>
          event.event === "reconciler.operation.lifecycle" &&
          event.operation === "delete" &&
          event.status === "success",
      ),
    ).toEqual([
      expect.objectContaining({
        resourceId: "rule",
        reason: "dependency-replaced",
        replacedDependency: "bus",
      }),
      expect.not.objectContaining({ reason: expect.anything() }),
    ]);
    runtime.close();
  });

  it("resumes after a crash that follows the removal of a dependent's record", async () => {
    const world = defineWorld();
    const resources = declare(world, "orders");
    const runtime = createRuntime(resources, "replace-dependents-crash", {
      // The key names the replaced resource, so that two replacements that
      // delete the same dependent don't share it.
      crashAfterStep: "state:delete:rule:replace:bus",
    });

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declare(world, "shop"));
    world.calls.length = 0;
    await expect(runtime.run("deploy-2")).rejects.toThrow(
      "simulated process crash",
    );
    expect(world.calls).toEqual(["delete:rule"]);

    await runtime.run("deploy-2");
    expect(world.calls).toEqual([
      "delete:rule",
      "delete:orders",
      "create:shop",
      "update:fn",
      "create:rule",
    ]);
    runtime.close();
  });

  it("deletes a dependent whose record has no edges, by the edges in code", async () => {
    const world = defineWorld();
    const resources = declare(world, "orders");
    const runtime = createRuntime(resources, "replace-dependents-no-edges");

    await runtime.run("deploy-1");
    removeEdges(runtime, "rule");
    resources.splice(0, resources.length, ...declare(world, "shop"));
    world.calls.length = 0;
    await runtime.run("deploy-2");

    expect(world.calls).toEqual([
      "delete:rule",
      "delete:orders",
      "create:shop",
      "update:fn",
      "create:rule",
    ]);
    runtime.close();
  });

  it("deletes the dependents that block the delete of a dependent it deletes", async () => {
    const world = defineWorld();
    const withTarget = (_bus: BaseResource, rule: BaseResource) => [
      new world.Target("target", {
        config: { name: "target" } as any,
        dependencies: { parent: rule },
      }),
    ];
    const resources = declare(world, "orders", withTarget);
    const runtime = createRuntime(resources, "replace-dependents-transitive");

    await runtime.run("deploy-1");
    resources.splice(
      0,
      resources.length,
      ...declare(world, "shop", withTarget),
    );
    world.calls.length = 0;
    await runtime.run("deploy-2");

    expect(world.calls).toEqual([
      "delete:target",
      "delete:rule",
      "delete:orders",
      "create:shop",
      "update:fn",
      "create:rule",
      "create:target",
    ]);
    runtime.close();
  });

  it("deletes a dependent that is replaced itself once", async () => {
    const world = defineWorld();
    const resources = declare(world, "orders");
    const runtime = createRuntime(resources, "replace-dependent-replaced");

    await runtime.run("deploy-1");
    resources.splice(
      0,
      resources.length,
      ...declare(world, "shop", undefined, "rule-2"),
    );
    world.calls.length = 0;
    await runtime.run("deploy-2");

    expect(world.calls).toEqual([
      "delete:rule",
      "delete:orders",
      "create:shop",
      "update:fn",
      "create:rule-2",
      "update:permission",
    ]);
    runtime.close();
  });

  it("deletes a dependent of several replaced resources once", async () => {
    const world = defineWorld();
    const declareTwo = (suffix: string) => {
      const [bus, rule, permission, fn] = declare(world, `orders${suffix}`);
      const other = new world.Bus("other", {
        config: { name: `other${suffix}` } as any,
      });
      rule!.dependOn(other);
      return [bus!, other, rule!, permission!, fn!];
    };
    const resources = declareTwo("");
    const runtime = createRuntime(resources, "replace-shared-dependent");

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareTwo("-2"));
    world.calls.length = 0;
    await runtime.run("deploy-2");

    expect(world.calls).toEqual([
      "delete:rule",
      "delete:orders",
      "delete:other",
      "create:orders-2",
      "create:other-2",
      "update:fn",
      "create:rule",
    ]);
    runtime.close();
  });

  it("deletes an orphan that blocks the delete of the replaced resource before it", async () => {
    const world = defineWorld();
    const withOld = (bus: BaseResource) => [
      new world.Rule("old-rule", {
        config: { name: "old-rule" } as any,
        dependencies: { parent: bus },
      }),
    ];
    const resources = declare(world, "orders", withOld);
    const runtime = createRuntime(resources, "replace-orphan-dependent", {
      registry: createResourceRegistry([
        world.Bus,
        world.Rule,
        world.Permission,
      ]),
    });

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declare(world, "shop"));
    world.calls.length = 0;
    await runtime.run("deploy-2");

    expect(world.calls.slice(0, 2).sort()).toEqual([
      "delete:old-rule",
      "delete:rule",
    ]);
    expect(world.calls.slice(2)).toEqual([
      "delete:orders",
      "create:shop",
      "update:fn",
      "create:rule",
    ]);
    expect(await runtime.state.get("old-rule")).toBeUndefined();
    runtime.close();
  });

  it("treats a dependent with no registered class as not blocking the delete, so the provider refuses the delete", async () => {
    const world = defineWorld();
    const withStray = (bus: BaseResource) => [
      new world.Stray("stray", {
        config: { name: "stray" } as any,
        dependencies: { parent: bus },
      }),
    ];
    const resources = declare(world, "orders", withStray);
    const runtime = createRuntime(resources, "replace-unregistered-dependent");

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declare(world, "shop"));
    world.calls.length = 0;
    await expect(runtime.run("deploy-2")).rejects.toThrow(
      "orders can't be deleted since it is in use",
    );

    // The rule was deleted for a replace of the bus that did not happen, so
    // it is created again on the bus as it is.
    expect(world.calls).toEqual(["delete:rule", "create:rule"]);
    for (const id of ["bus", "rule", "permission", "stray"]) {
      expect(await runtime.state.get(id)).toBeDefined();
    }
    runtime.close();
  });

  it("replaces a resource when a dependent has no registered class, and warns about the dependent in the sweep", async () => {
    const world = defineWorld();
    const declareFn = (fnName: string, withMapping: boolean) => {
      const bus = new world.Bus("bus", { config: { name: "orders" } as any });
      const fn = new world.Permission("fn", {
        config: { name: fnName } as any,
        dependencies: { parent: bus },
      });
      const mapping = new world.Mapping("mapping", {
        config: { name: "mapping" } as any,
        dependencies: { parent: fn },
      });
      return withMapping ? [bus, fn, mapping] : [bus, fn];
    };
    const resources = declareFn("fn", true);
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(resources, "replace-unlisted-type", {
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareFn("fn-2", false));
    world.calls.length = 0;
    events.length = 0;
    await runtime.run("deploy-2");

    expect(world.calls).toEqual(["delete:fn", "create:fn-2"]);
    expect(decisions(events)).toEqual({ bus: "noop", fn: "replace" });
    expect(
      events.filter(
        (event) => event.event === "reconciler.orphan-deletion.skipped",
      ),
    ).toEqual([
      expect.objectContaining({
        resourceId: "mapping",
        resourceType: world.Mapping.type,
      }),
    ]);
    expect(await runtime.state.get("mapping")).toBeDefined();
    runtime.close();
  });

  it("fails at the provider and keeps state when a replaced bus has an orphan rule with no registered class", async () => {
    const world = defineWorld();
    const resources = declare(world, "orders");
    const runtime = createRuntime(resources, "replace-unlisted-bus");
    const busAndFn = () => {
      const [bus, , , fn] = declare(world, "shop");
      return [bus!, fn!];
    };

    await runtime.run("deploy-1");
    // No resource in code is a rule, so the rule has no registered class,
    // and deploy deletes the bus without deleting the rule first.
    resources.splice(0, resources.length, ...busAndFn());
    world.calls.length = 0;
    await expect(runtime.run("deploy-2")).rejects.toThrow(
      "orders can't be deleted since it is in use",
    );
    expect(world.calls).toEqual([]);
    expect(await runtime.state.get("bus")).toMatchObject({
      params: { name: "orders" },
    });
    for (const id of ["rule", "permission", "fn"]) {
      expect(await runtime.state.get(id)).toBeDefined();
    }

    // A re-run fails in the same way.
    await runtime.abandon("deploy-2");
    await expect(runtime.run("deploy-3")).rejects.toThrow(
      "orders can't be deleted since it is in use",
    );
    expect(world.calls).toEqual([]);

    // With the rule declared again, the rename deletes the rule first.
    await runtime.abandon("deploy-3");
    resources.splice(0, resources.length, ...declare(world, "shop"));
    await runtime.run("deploy-4");
    expect(world.calls).toEqual([
      "delete:rule",
      "delete:orders",
      "create:shop",
      "update:fn",
      "create:rule",
    ]);
    runtime.close();
  });

  it("creates the dependents on the next deploy when one fails to be created again", async () => {
    const world = defineWorld();
    const resources = declare(world, "orders");
    const runtime = createRuntime(resources, "replace-dependents-failed");

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declare(world, "shop"));
    world.failCreate.add("rule");
    world.calls.length = 0;
    await expect(runtime.run("deploy-2")).rejects.toThrow(
      "create rule rejected",
    );
    expect(await runtime.state.get("bus")).toMatchObject({
      params: { name: "shop" },
    });
    expect(await runtime.state.get("rule")).toBeUndefined();

    await runtime.abandon("deploy-2");
    world.failCreate.clear();
    await runtime.run("deploy-3");

    expect(world.calls).toEqual([
      "delete:rule",
      "delete:orders",
      "create:shop",
      "update:fn",
      "create:rule",
    ]);
    expect(Object.fromEntries(world.live)).toEqual({
      shop: { parent: undefined, blocks: false },
      rule: { parent: "shop", blocks: true },
      permission: { parent: "rule", blocks: false },
      fn: { parent: "shop", blocks: false },
    });
    runtime.close();
  });

  it("resumes after a crash between the deletes of the dependents", async () => {
    const world = defineWorld();
    const withTarget = (_bus: BaseResource, rule: BaseResource) => [
      new world.Target("target", {
        config: { name: "target" } as any,
        dependencies: { parent: rule },
      }),
    ];
    const resources = declare(world, "orders", withTarget);
    const runtime = createRuntime(resources, "replace-dependents-resume", {
      crashAfterStep:
        "notation:deploy:bus:replace:dependents:target:delete:remote:attempt:0",
    });

    await runtime.run("deploy-1");
    resources.splice(
      0,
      resources.length,
      ...declare(world, "shop", withTarget),
    );
    world.calls.length = 0;
    await expect(runtime.run("deploy-2")).rejects.toThrow(
      "simulated process crash",
    );
    expect(world.calls).toEqual(["delete:target"]);

    await runtime.run("deploy-2");
    expect(world.calls).toEqual([
      "delete:target",
      "delete:rule",
      "delete:orders",
      "create:shop",
      "update:fn",
      "create:rule",
      "create:target",
    ]);
    runtime.close();
  });

  it("leaves in place the dependents that do not block the delete", async () => {
    const world = defineWorld();
    const declareBus = (busName: string) => {
      const bus = new world.Bus("bus", { config: { name: busName } as any });
      const fn = new world.Permission("fn", {
        config: { name: "fn" } as any,
        dependencies: { parent: bus },
      });
      return [bus, fn];
    };
    const resources = declareBus("orders");
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(resources, "replace-keeps-dependents", {
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declareBus("shop"));
    world.calls.length = 0;
    await runtime.run("deploy-2");

    expect(world.calls).toEqual(["delete:orders", "create:shop", "update:fn"]);
    expect(await runtime.state.get("fn")).toMatchObject({
      params: { name: "fn", parent: "shop" },
    });
    expect(
      events.filter(
        (event) =>
          event.event === "reconciler.operation.lifecycle" &&
          "reason" in event &&
          event.reason === "dependency-replaced",
      ),
    ).toEqual([]);
    runtime.close();
  });

  it("does not list state to replace a resource whose type no class lists in blocksDeleteOf", async () => {
    const world = defineWorld();
    // The rule lists the bus type, so a class in code blocks the delete of
    // a bus, but none blocks the delete of a function.
    const declareTree = (fnName: string) => {
      const bus = new world.Bus("bus", { config: { name: "orders" } as any });
      const fn = new world.Permission("fn", {
        config: { name: fnName } as any,
        dependencies: { parent: bus },
      });
      const mapping = new world.Mapping("mapping", {
        config: { name: "mapping" } as any,
        dependencies: { parent: fn },
      });
      const rule = new world.Rule("rule", {
        config: { name: "rule" } as any,
        dependencies: { parent: bus },
      });
      return [bus, fn, mapping, rule];
    };
    const resources = declareTree("fn");
    const runtime = createRuntime(resources, "replace-skips-listing");

    await runtime.run("deploy-1");
    const values = vi.spyOn(runtime.state, "values");
    await runtime.run("deploy-1b");
    const callsWithoutReplacement = values.mock.calls.length;
    values.mockClear();
    resources.splice(0, resources.length, ...declareTree("fn-2"));
    world.calls.length = 0;
    await runtime.run("deploy-2");

    expect(world.calls).toEqual(["delete:fn", "create:fn-2", "update:mapping"]);
    expect(values.mock.calls.length).toBe(callsWithoutReplacement);
    runtime.close();
  });

  it("in a dry run, deletes nothing", async () => {
    const world = defineWorld();
    const withOld = (bus: BaseResource) => [
      new world.Rule("old-rule", {
        config: { name: "old-rule" } as any,
        dependencies: { parent: bus },
      }),
    ];
    const resources = declare(world, "orders", withOld);
    const options = {
      dryRun: false,
      registry: createResourceRegistry([
        world.Bus,
        world.Rule,
        world.Permission,
      ]),
      emit: (event: ReconcilerEvent) => void events.push(event),
    };
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(
      resources,
      "replace-dependents-dry-run",
      options,
    );

    await runtime.run("deploy-1");
    resources.splice(0, resources.length, ...declare(world, "shop"));
    options.dryRun = true;
    world.calls.length = 0;
    events.length = 0;
    await runtime.run("dry-run");

    expect(world.calls).toEqual([]);
    // A dry run keeps the records it would delete, and does not create the
    // new bus, so the rule and the function read the old bus's name.
    expect(decisions(events)).toEqual({
      bus: "replace",
      rule: "noop",
      permission: "noop",
      fn: "noop",
    });
    // The sweep reports the delete of the orphan a second time.
    expect(
      events
        .filter(
          (event) =>
            event.event === "reconciler.operation.lifecycle" &&
            event.operation === "delete" &&
            event.status === "dry-run",
        )
        .map((event: any) => event.resourceId)
        .sort(),
    ).toEqual(["bus", "old-rule", "old-rule", "rule"]);
    expect(await runtime.state.get("rule")).toMatchObject({
      params: { name: "rule", parent: "orders" },
    });
    expect(await runtime.state.get("old-rule")).toBeDefined();
    runtime.close();
  });
});

describe("contributions and output refs", () => {
  it("deploys a contributor first and fills in its output refs", async () => {
    const created: Record<string, unknown>[] = [];
    const Queue = resource({ type: "test/durable/queue", provider: "test" })
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
        },
        arn: {
          presence: "required",
          propertyType: "computed",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          created.push(params);
          return { arn: `arn:${params.name}` } as any;
        },
        delete: async () => undefined,
      });
    const Fn = resource({ type: "test/durable/function", provider: "test" })
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
        },
        env: {
          value: v.record(v.string(), v.string()),
          presence: "optional",
          propertyType: "param",
          collect: mergeContributions,
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          created.push(params);
        },
        delete: async () => undefined,
      });
    // Listed before the queue, so only the implied edge orders the deploy.
    const fn = new Fn("fn", { config: { name: "f" } as any });
    const queue = new Queue("queue", { config: { name: "orders" } as any });
    fn.contribute({ env: { QUEUE: (queue as any).outputRef("arn") } } as any);
    const runtime = createRuntime([fn, queue], "contributions");

    await runtime.run("contributions-execution");
    expect(created).toEqual([
      { name: "orders" },
      { name: "f", env: { QUEUE: "arn:orders" } },
    ]);
    expect(await runtime.state.get("fn")).toMatchObject({
      params: { name: "f", env: { QUEUE: "arn:orders" } },
      dependsOn: ["queue"],
    });
    runtime.close();
  });

  it("deploys the deps of a function contribution first and runs it with their outputs", async () => {
    const created: Record<string, unknown>[] = [];
    const Queue = resource({ type: "test/durable/queue", provider: "test" })
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
        },
        arn: {
          presence: "required",
          propertyType: "computed",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          created.push(params);
          return { arn: `arn:${params.name}` } as any;
        },
        delete: async () => undefined,
      });
    const Fn = resource({ type: "test/durable/function", provider: "test" })
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
        },
        env: {
          value: v.record(v.string(), v.string()),
          presence: "optional",
          propertyType: "param",
          collect: mergeContributions,
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          created.push(params);
        },
        delete: async () => undefined,
      });
    // Listed before the queue, so only the declared deps order the deploy.
    const fn = new Fn("fn", { config: { name: "f" } as any });
    const queue = new Queue("queue", { config: { name: "orders" } as any });
    fn.contribute(
      ({ deps }) => ({ env: { QUEUE: `${(deps.queue.output as any).arn}/*` } }),
      { deps: { queue } },
    );
    const runtime = createRuntime([fn, queue], "function-contributions");

    await runtime.run("function-contributions-execution");
    expect(created).toEqual([
      { name: "orders" },
      { name: "f", env: { QUEUE: "arn:orders/*" } },
    ]);
    expect(await runtime.state.get("fn")).toMatchObject({
      params: { name: "f", env: { QUEUE: "arn:orders/*" } },
      dependsOn: ["queue"],
    });
    runtime.close();
  });
});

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
    }>({ type: "test/durable/validated-updated", provider: "test" })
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
    }>({ type: "test/durable/validated-queue", provider: "test" })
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
    }>({ type: "test/durable/validated-orphan", provider: "test" })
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

describe("dependency cycles", () => {
  /**
   * Workers that bind each other by name, as Cloudflare Workers do through
   * service bindings. The fake provider refuses an upload that binds a
   * Worker that doesn't exist. It refuses the delete of a Worker that
   * another Worker binds, unless that Worker is one of the dependents that
   * deploy passes to the delete. With `versioned`, each create and update makes a new
   * version, and bindings are not checked. With `blocksDelete`, a Worker
   * blocks the delete of the Workers it depends on, so a replacement deletes
   * them first, and bindings are not checked. With `readable`, a read
   * reports whether the Worker exists.
   */
  function defineWorkers(
    opts: {
      versioned?: boolean;
      blocksDelete?: boolean;
      readable?: boolean;
    } = {},
  ) {
    const remote = new Map<string, string[]>();
    const calls: string[] = [];
    const failCreate = new Set<string>();
    const failDelete = new Set<string>();
    let version = 0;
    const put = (verb: string, params: any) => {
      const bindings: string[] = params.bindings ?? [];
      for (const bound of bindings) {
        if (
          opts.versioned ||
          opts.blocksDelete ||
          bound === params.name ||
          remote.has(bound)
        ) {
          continue;
        }
        throw new Error(`${params.name} binds ${bound}, which does not exist`);
      }
      remote.set(params.name, bindings);
      calls.push(`${verb} ${params.name} [${bindings.join(", ")}]`);
    };
    const type = "test/durable/cycle-worker" as const;
    const Worker = resource({
      type,
      provider: "test",
      deleteTakesDependents: true,
      ...(opts.blocksDelete ? { blocksDeleteOf: [type] } : {}),
    })
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          primaryKey: true,
          value: v.string(),
        },
        bindings: {
          propertyType: "param",
          presence: "optional",
          value: v.array(v.string()),
          collect: (items: string[][]) => items.flat(),
        },
        version: {
          propertyType: "computed",
          presence: "optional",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          if (failCreate.delete(params.name)) {
            throw new Error(`create ${params.name} failed`);
          }
          put("create", params);
        },
        read: opts.versioned
          ? async () => ({ version: `v${(version += 1)}` }) as any
          : opts.readable
            ? async (key: any) => {
                if (!remote.has(key.name)) {
                  throw new ResourceNotFoundError(`${key.name} not found`);
                }
                return {} as any;
              }
            : undefined,
        update: async (_key: any, _patch: any, params: any) =>
          put("update", params),
        delete: async (
          key: any,
          _state: any,
          _context: any,
          deletion?: ResourceDeletion,
        ) => {
          if (failDelete.has(key.name)) {
            throw new Error(`delete ${key.name} failed`);
          }
          const dependents = new Set(
            deletion?.dependents.map(({ params }) => params.name),
          );
          for (const [other, bindings] of remote) {
            if (opts.blocksDelete || dependents.has(other)) continue;
            if (other !== key.name && bindings.includes(key.name)) {
              throw new Error(`${other} still binds ${key.name}`);
            }
          }
          remote.delete(key.name);
          calls.push(`delete ${key.name}`);
        },
      });
    const worker = (id: string, name = id): BaseResource =>
      new Worker(id, { config: { name } as any });
    const bind = (from: BaseResource, to: BaseResource, output = "name") =>
      from.contribute({ bindings: [to.outputRef(output)] } as any);
    return { Worker, worker, bind, remote, calls, failCreate, failDelete };
  }

  it("creates one member as a placeholder, and updates it once the other exists", async () => {
    const { worker, bind, remote, calls } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime([a, b], "cycle-create", {
      emit: (event) => void events.push(event),
    });

    await runtime.run("cycle-create-1");

    expect(calls).toEqual(["create a []", "create b [a]", "update a [b]"]);
    expect(remote).toEqual(
      new Map([
        ["a", ["b"]],
        ["b", ["a"]],
      ]),
    );
    expect(await runtime.state.get("a")).toMatchObject({
      params: { name: "a", bindings: ["b"] },
      dependsOn: ["b"],
    });
    expect(
      events
        .filter((event) => event.event === "reconciler.deploy.decision")
        .map(({ resourceId, decision, placeholder }: any) => ({
          resourceId,
          decision,
          ...(placeholder ? { placeholder } : {}),
        })),
    ).toEqual([
      { resourceId: "a", decision: "create", placeholder: true },
      { resourceId: "b", decision: "create" },
      { resourceId: "a", decision: "update" },
    ]);

    calls.length = 0;
    await runtime.run("cycle-create-2");
    expect(calls).toEqual([]);
    runtime.close();
  });

  it("updates a placeholder that a failed deploy left", async () => {
    const { worker, bind, calls, failCreate } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const runtime = createRuntime([a, b], "cycle-resume");
    failCreate.add("b");

    await expect(runtime.run("cycle-resume-1")).rejects.toThrow(
      "create b failed",
    );
    expect(calls).toEqual(["create a []"]);
    expect(await runtime.state.get("a")).toMatchObject({
      params: { name: "a" },
    });

    calls.length = 0;
    await runtime.run("cycle-resume-2");
    expect(calls).toEqual(["create b [a]", "update a [b]"]);
    runtime.close();
  });

  it("creates a placeholder whose record is a creating record", async () => {
    const { worker, bind, remote, calls } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const runtime = createRuntime([a, b], "cycle-creating");
    await runtime.storeClient
      .store(durable.resourceStateStore, runtime.state.storeId("a"))
      .update(() => ({
        ...resourceStateRecord("a"),
        type: "test/durable/cycle-worker",
        params: { name: "a" },
        output: { name: "a" },
        lastOperation: "creating" as const,
      }));

    await runtime.run("cycle-creating-1");

    expect(calls).toEqual(["create a []", "create b [a]", "update a [b]"]);
    expect(remote).toEqual(
      new Map([
        ["a", ["b"]],
        ["b", ["a"]],
      ]),
    );
    expect(await runtime.state.get("a")).toMatchObject({
      lastOperation: "update",
      params: { name: "a", bindings: ["b"] },
    });
    runtime.close();
  });

  it("creates a dependent outside the cycle after the cycle settles", async () => {
    const { worker, bind, calls } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    const c = worker("c");
    bind(a, b);
    bind(b, a);
    bind(c, a);
    const runtime = createRuntime([c, a, b], "cycle-dependent");

    await runtime.run("cycle-dependent-1");

    expect(calls).toEqual([
      "create a []",
      "create b [a]",
      "update a [b]",
      "create c [a]",
    ]);
    runtime.close();
  });

  it("does not create a dependent outside the cycle when the cycle fails after its placeholder exists", async () => {
    const { worker, bind, calls, failCreate } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    const c = worker("c");
    bind(a, b);
    bind(b, a);
    bind(c, a);
    const runtime = createRuntime([c, a, b], "cycle-dependent-fail");
    failCreate.add("b");

    await expect(runtime.run("cycle-dependent-fail-1")).rejects.toThrow(
      "create b failed",
    );
    expect(calls).toEqual(["create a []"]);

    calls.length = 0;
    await runtime.run("cycle-dependent-fail-2");
    expect(calls).toEqual(["create b [a]", "update a [b]", "create c [a]"]);
    runtime.close();
  });

  it("updates a member that reads an output of a later member that an update changes", async () => {
    const { worker, bind, calls } = defineWorkers();
    const build = (target: string) => {
      const a = worker("a");
      const b = worker("b");
      const c = worker("c");
      const d = worker("d");
      a.contribute({ bindings: b.outputRef("bindings") } as any);
      bind(b, a);
      bind(b, target === "c" ? c : d);
      return [c, d, a, b];
    };
    const resources = build("c");
    const runtime = createRuntime(resources, "cycle-update-read");
    await runtime.run("cycle-update-read-1");
    expect(calls.slice(2)).toEqual([
      "create a []",
      "create b [a, c]",
      "update a [a, c]",
    ]);
    calls.length = 0;

    resources.splice(0, 4, ...build("d"));
    await runtime.run("cycle-update-read-2");

    expect(calls).toEqual(["update b [a, d]", "update a [a, d]"]);
    runtime.close();
  });

  it("fails before any change when a member takes an output of the placeholder that an update changes", async () => {
    const { worker, bind, calls } = defineWorkers({ versioned: true });
    const a = worker("a");
    const b = worker("b");
    bind(a, b, "version");
    bind(b, a, "version");
    const runtime = createRuntime([a, b], "cycle-unsettled");

    const run = runtime.run("cycle-unsettled-1");
    await expect(run).rejects.toThrow(ResourceCycleError);
    await expect(run).rejects.toThrow(
      "b reads a.version, an output of a, which is in a cycle with it.",
    );
    expect(calls).toEqual([]);
    await expect(
      createPlan({
        resources: [a, b],
        state: runtime.state,
        app: "shop",
        stage: "prod",
      }),
    ).rejects.toThrow("b reads a.version");
    runtime.close();
  });

  // Before `a` exists, the contribution stops when it reads `a`'s name, so
  // the validate step does not see that it also reads `a`'s version.
  it("fails in the member's params step when it reads an output of the placeholder that an update changes only once the placeholder exists", async () => {
    const { worker, bind, calls, remote } = defineWorkers({ versioned: true });
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    b.contribute(
      ({ deps }: any) => ({
        bindings: [deps.a.output.name, deps.a.output.version],
      }),
      { deps: { a } },
    );
    const runtime = createRuntime([a, b], "cycle-late-read");

    // The check in the params step throws `ResourceCycleError`, which fails
    // `b`'s node. The full node of `a` is left as it is.
    await expect(runtime.run("cycle-late-read-1")).rejects.toMatchObject({
      name: "ResourcesFailedError",
      failed: [
        {
          resourceId: "b",
          message: expect.stringContaining(
            "b reads a.version, an output of a, which is in a cycle with it.",
          ),
        },
      ],
      blocked: [{ resourceId: "a", after: ["b"] }],
    });
    // The placeholder was created without its contributions, as on any first
    // deploy of the cycle, and `b` has no record.
    expect(calls).toEqual(["create a []"]);
    expect(remote.has("b")).toBe(false);
    expect(await runtime.state.get("b")).toBeUndefined();
    expect(await runtime.state.get("a")).toMatchObject({
      params: { name: "a" },
    });

    // Now that `a` exists, the next deploy refuses before any change.
    calls.length = 0;
    await expect(runtime.run("cycle-late-read-2")).rejects.toThrow(
      ResourceCycleError,
    );
    expect(calls).toEqual([]);
    runtime.close();
  });

  it("deletes the members of a cycle in destroy while a member in state still refers to them", async () => {
    const { worker, bind, remote, calls } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const runtime = createRuntime([a, b], "cycle-destroy");
    await runtime.run("cycle-destroy-1");
    calls.length = 0;

    await runtime.destroy("cycle-destroy-2");

    expect(calls).toEqual(["delete b", "delete a"]);
    expect(remote.size).toBe(0);
    expect(await runtime.state.values()).toHaveLength(0);
    runtime.close();
  });

  it("replaces two members that refer to each other in one deploy", async () => {
    const { worker, bind, calls, remote } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const resources = [a, b];
    const runtime = createRuntime(resources, "cycle-rename-both");
    await runtime.run("cycle-rename-both-1");
    calls.length = 0;

    const nextA = worker("a", "a2");
    const nextB = worker("b", "b2");
    bind(nextA, nextB);
    bind(nextB, nextA);
    resources.splice(0, 2, nextA, nextB);
    await runtime.run("cycle-rename-both-2");

    // The placeholder a is replaced first, without its contributions.
    expect(calls).toEqual([
      "delete a",
      "create a2 []",
      "delete b",
      "create b2 [a2]",
      "update a2 [b2]",
    ]);
    expect(remote).toEqual(
      new Map([
        ["a2", ["b2"]],
        ["b2", ["a2"]],
      ]),
    );
    runtime.close();
  });

  it("keeps the contributions that don't refer to other members in the placeholder", async () => {
    const { worker, bind, calls } = defineWorkers();
    const shared = worker("shared");
    const a = worker("a");
    const b = worker("b");
    bind(a, shared);
    bind(a, b);
    bind(b, a);
    const runtime = createRuntime([a, b, shared], "cycle-kept");

    await runtime.run("cycle-kept-1");
    expect(calls).toEqual([
      "create shared []",
      "create a [shared]",
      "create b [a]",
      "update a [b, shared]",
    ]);

    calls.length = 0;
    await runtime.destroy("cycle-kept-2");
    expect(calls).toEqual(["delete b", "delete a", "delete shared"]);
    runtime.close();
  });

  it("does not run a check on a placeholder that leaves out the field the check requires", async () => {
    const { Worker, worker, bind, calls } = defineWorkers();
    const bindsB = v.pipe(
      v.array(v.string()),
      v.check((bindings) => bindings.includes("b"), "Must bind b"),
    );
    const shared = worker("shared");
    const a: BaseResource = new Worker("a", {
      config: { name: "a" } as any,
      checks: { bindings: bindsB } as any,
    });
    const b = worker("b");
    bind(a, shared);
    bind(a, b);
    bind(b, a);
    const runtime = createRuntime([a, b, shared], "cycle-check");

    await runtime.run("cycle-check-1");
    expect(calls).toEqual([
      "create shared []",
      "create a [shared]",
      "create b [a]",
      "update a [b, shared]",
    ]);
    runtime.close();
  });

  it("runs the check on the full params of the placeholder in the next pass", async () => {
    const { Worker, worker, bind, calls } = defineWorkers();
    const a: BaseResource = new Worker("a", {
      config: { name: "a" } as any,
      checks: {
        bindings: v.pipe(
          v.array(v.string()),
          v.check((bindings) => bindings.includes("c"), "Must bind c"),
        ),
      } as any,
    });
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const runtime = createRuntime([a, b], "cycle-check-fails");

    await expect(runtime.run("cycle-check-fails-1")).rejects.toThrow(
      /^Invalid bindings for a \(test\/durable\/cycle-worker\) at deploy.*: Must bind c$/,
    );
    // Before deploy, b's name is unknown, so the check of a's bindings is
    // left to the pass that has it.
    expect(calls).toEqual(["create a []", "create b [a]"]);
    runtime.close();
  });

  it("does not read a placeholder that it created for drift in the next pass", async () => {
    const { worker, bind } = defineWorkers({ versioned: true });
    const a = worker("a");
    const b = worker("b");
    // A contribution that sets nothing, so that the placeholder's full params
    // are its placeholder params, and the next pass decides noop for it.
    a.contribute(() => ({}), { deps: { b } });
    bind(b, a);
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime([a, b], "cycle-drift", {
      driftDetection: true,
      emit: (event) => void events.push(event),
    });

    await runtime.run("cycle-drift-1");
    // Only the read that follows each create.
    expect(
      events
        .filter(
          (event: any) =>
            event.event === "reconciler.operation.lifecycle" &&
            event.operation === "read" &&
            event.status === "start",
        )
        .map((event: any) => event.resourceId),
    ).toEqual(["a", "b"]);
    runtime.close();
  });

  it("reads a placeholder that has a record once for drift", async () => {
    const { worker, bind, calls } = defineWorkers({ readable: true });
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime([a, b], "cycle-drift-kept", {
      driftDetection: true,
      emit: (event) => void events.push(event),
    });
    await runtime.run("cycle-drift-kept-1");
    events.length = 0;
    calls.length = 0;

    await runtime.run("cycle-drift-kept-2");

    expect(calls).toEqual([]);
    expect(
      events
        .filter(
          (event: any) =>
            event.event === "reconciler.operation.lifecycle" &&
            event.operation === "read" &&
            event.status === "start",
        )
        .map((event: any) => event.resourceId),
    ).toEqual(["a", "b"]);
    expect(
      events
        .filter((event) => event.event === "reconciler.deploy.decision")
        .map(({ resourceId, decision }: any) => ({ resourceId, decision })),
    ).toEqual([
      { resourceId: "b", decision: "noop" },
      { resourceId: "a", decision: "noop" },
    ]);
    runtime.close();
  });

  it("does not trip the create guard in a dry run of a new cycle", async () => {
    const { worker, bind, calls } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const runtime = createRuntime([a, b], "cycle-dry-run", { dryRun: true });

    // A dry run creates nothing, so b can't read the name of a, as in any
    // new chain of resources.
    const run = runtime.run("cycle-dry-run-1");
    await expect(run).rejects.toThrow(
      "Output a.name was read before a was deployed",
    );
    await expect(run).rejects.not.toThrow(ResourceCycleError);
    expect(calls).toEqual([]);
    runtime.close();
  });

  it("runs only the first pass in a dry run, so a replacement is not decided twice", async () => {
    const { worker, bind, calls } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const resources = [a, b];
    const options = { dryRun: false };
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(resources, "cycle-dry-run-replace", {
      get dryRun() {
        return options.dryRun;
      },
      emit: (event) => void events.push(event),
    });
    await runtime.run("cycle-dry-run-replace-1");
    calls.length = 0;
    events.length = 0;

    const nextA = worker("a");
    const nextB = worker("b", "b2");
    bind(nextA, nextB);
    bind(nextB, nextA);
    resources.splice(0, 2, nextA, nextB);
    options.dryRun = true;
    await runtime.run("cycle-dry-run-replace-2");

    expect(calls).toEqual([]);
    expect(
      events
        .filter((event) => event.event === "reconciler.deploy.decision")
        .map((event: any) => [event.resourceId, event.decision]),
    ).toEqual([
      ["b", "replace"],
      ["a", "noop"],
    ]);
    runtime.close();
  });

  it("refuses a cycle whose members block each other's delete before any change", async () => {
    const { worker, bind, calls } = defineWorkers({ blocksDelete: true });
    const resources = [worker("a")];
    const runtime = createRuntime(resources, "cycle-cascade");
    await runtime.run("cycle-cascade-1");
    calls.length = 0;

    const a = worker("a", "a2");
    const b = worker("b");
    bind(a, b);
    b.dependOn(a);
    resources.splice(0, 1, a, b);
    const run = runtime.run("cycle-cascade-2");
    await expect(run).rejects.toThrow(ResourceCycleError);
    await expect(run).rejects.toThrow(
      "The resources a and b depend on each other, and each blocks the delete of the one it depends on.",
    );
    expect(calls).toEqual([]);
    runtime.close();
  });

  it("refuses a cycle whose members block each other's delete through a member that is not a placeholder", async () => {
    const { worker, bind, calls } = defineWorkers({ blocksDelete: true });
    const p = worker("p");
    const d = worker("d");
    const r = worker("r");
    bind(p, d);
    d.dependOn(r);
    bind(r, p);
    const runtime = createRuntime([p, d, r], "cycle-cascade-binding");

    const run = runtime.run("cycle-cascade-binding-1");
    await expect(run).rejects.toThrow(ResourceCycleError);
    await expect(run).rejects.toThrow(
      "The resources p, r and d depend on each other",
    );
    expect(calls).toEqual([]);
    runtime.close();
  });

  it("destroys a cycle when a member has a new dependency with no record", async () => {
    const { worker, bind, calls } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const resources = [a, b];
    const runtime = createRuntime(resources, "cycle-missing-dependency");
    await runtime.run("cycle-missing-dependency-1");
    calls.length = 0;

    const role = worker("role");
    const nextA = worker("a");
    const nextB = worker("b");
    nextA.dependOn(role);
    bind(nextA, nextB);
    bind(nextB, nextA);
    resources.splice(0, 2, role, nextA, nextB);

    await runtime.destroy("cycle-missing-dependency-2");

    expect(calls).toEqual(["delete b", "delete a"]);
    runtime.close();
  });

  it("replaces a member that another member refers to, and updates that member with the new output", async () => {
    const { worker, bind, calls } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const resources = [a, b];
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(resources, "cycle-replace", {
      emit: (event) => void events.push(event),
    });
    await runtime.run("cycle-replace-1");
    calls.length = 0;
    events.length = 0;

    const nextA = worker("a");
    const nextB = worker("b", "b2");
    bind(nextA, nextB);
    bind(nextB, nextA);
    resources.splice(0, 2, nextA, nextB);
    await runtime.run("cycle-replace-2");

    expect(calls).toEqual(["delete b", "create b2 [a]", "update a [b2]"]);
    runtime.close();
  });
  it("creates a placeholder again in the first pass when it was deleted outside Notation", async () => {
    const { worker, bind, remote, calls } = defineWorkers({ readable: true });
    const shared = worker("shared");
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const resources = [shared, a, b];
    const runtime = createRuntime(resources, "cycle-placeholder-gone", {
      driftDetection: true,
    });
    await runtime.run("cycle-placeholder-gone-1");
    remote.delete("a");
    calls.length = 0;

    const nextA = worker("a");
    const nextB = worker("b");
    bind(nextA, nextB);
    bind(nextB, nextA);
    bind(nextB, shared);
    resources.splice(1, 2, nextA, nextB);
    await runtime.run("cycle-placeholder-gone-2");

    expect(calls).toEqual([
      "create a []",
      "update b [a, shared]",
      "update a [b]",
    ]);
    runtime.close();
  });

  // c is outside the cycle, but its record depends on b, so deploy passes
  // it to the delete of b as a dependent, and the provider allows the delete.
  it("replaces a member that a resource outside the cycle refers to", async () => {
    const { worker, bind, calls } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    const c = worker("c");
    bind(a, b);
    bind(b, a);
    bind(c, b);
    const resources = [a, b, c];
    const runtime = createRuntime(resources, "cycle-replace-outside");
    await runtime.run("cycle-replace-outside-1");
    calls.length = 0;

    const nextA = worker("a");
    const nextB = worker("b", "b2");
    const nextC = worker("c");
    bind(nextA, nextB);
    bind(nextB, nextA);
    bind(nextC, nextB);
    resources.splice(0, 3, nextA, nextB, nextC);

    await runtime.run("cycle-replace-outside-2");

    expect(calls).toEqual([
      "delete b",
      "create b2 [a]",
      "update a [b2]",
      "update c [b2]",
    ]);
    runtime.close();
  });

  it("leaves the delete of a replaced member to the provider when a resource that is not in state refers to it", async () => {
    const { worker, bind, calls, remote } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const resources = [a, b];
    const runtime = createRuntime(resources, "cycle-replace-foreign");
    await runtime.run("cycle-replace-foreign-1");
    calls.length = 0;
    remote.set("other-app", ["b"]);

    const nextA = worker("a");
    const nextB = worker("b", "b2");
    bind(nextA, nextB);
    bind(nextB, nextA);
    resources.splice(0, 2, nextA, nextB);

    await expect(runtime.run("cycle-replace-foreign-2")).rejects.toThrow(
      "other-app still binds b",
    );
    expect(calls).toEqual([]);
    expect(remote.get("a")).toEqual(["b"]);
    runtime.close();
  });

  it("deletes two orphans that refer to each other in the sweep", async () => {
    const { Worker, worker, bind, calls, remote } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const resources = [a, b];
    const runtime = createRuntime(resources, "cycle-orphans", {
      registry: createResourceRegistry([Worker as any]),
    });
    await runtime.run("cycle-orphans-1");
    calls.length = 0;

    resources.splice(0, 2);
    await runtime.run("cycle-orphans-2");

    expect([...calls].sort()).toEqual(["delete a", "delete b"]);
    expect(remote.size).toBe(0);
    expect(await runtime.state.values()).toHaveLength(0);
    runtime.close();
  });

  it("goes on with the sweep after a failed delete of an orphan in a loop, and keeps only what the failed orphan depends on", async () => {
    const { Worker, worker, bind, calls, remote, failDelete } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    const c = worker("c");
    bind(a, b);
    bind(b, a);
    bind(c, a);
    const resources = [a, b, c];
    const runtime = createRuntime(resources, "cycle-orphans-failure", {
      registry: createResourceRegistry([Worker as any]),
    });
    await runtime.run("cycle-orphans-1");
    calls.length = 0;

    // The loop and c, which depends on it, cannot be ordered, so the sweep
    // deletes them one at a time in storage order: a, b, c. The delete of a
    // fails, and a depends on b, so b is kept. c depends on neither, so it
    // is deleted.
    resources.splice(0, 3);
    failDelete.add("a");
    await expect(runtime.run("cycle-orphans-2")).rejects.toMatchObject({
      name: "ResourcesFailedError",
      failed: [{ resourceId: "a" }],
      blocked: [{ resourceId: "b", after: ["a"] }],
    });
    expect(calls).toEqual(["delete c"]);

    failDelete.clear();
    await runtime.run("cycle-orphans-3");
    expect(calls).toEqual(["delete c", "delete a", "delete b"]);
    expect(remote.size).toBe(0);
    runtime.close();
  });

  it("refuses a cycle whose members block each other's delete when a resource outside it blocks a member too", async () => {
    const { worker, bind, calls } = defineWorkers({ blocksDelete: true });
    const a = worker("a");
    const b = worker("b");
    const c = worker("c");
    bind(a, b);
    bind(b, a);
    bind(c, b);
    const runtime = createRuntime([a, b, c], "cycle-replace-outside-blocks");

    await expect(runtime.run("cycle-replace-outside-blocks-1")).rejects.toThrow(
      ResourceCycleError,
    );
    expect(calls).toEqual([]);
    runtime.close();
  });

  it("replaces a member that it took over inside its apply node, when no record blocks the delete", async () => {
    const remote = new Map<string, { path: string; bindings: string[] }>();
    const calls: string[] = [];
    const type = "test/durable/cycle-takeover" as const;
    const Bound = resource({ type, provider: "test" })
      .defineSchema({
        name: {
          propertyType: "param",
          presence: "required",
          primaryKey: true,
          value: v.string(),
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
        create: async (params: any) => {
          const bindings: string[] = params.bindings ?? [];
          calls.push(`create ${params.name} [${bindings.join(", ")}]`);
          if (remote.has(params.name)) {
            throw new ResourceAlreadyExistsError(
              `${params.name} already exists`,
            );
          }
          const missing = bindings.find((bound) => !remote.has(bound));
          if (missing) {
            throw new Error(
              `${params.name} binds ${missing}, which does not exist`,
            );
          }
          remote.set(params.name, { path: params.path, bindings });
        },
        read: async (key: any) => {
          const found = remote.get(key.name);
          if (!found) throw new ResourceNotFoundError(`${key.name} not found`);
          return { name: key.name, ...found } as any;
        },
        update: async (_key: any, _patch: any, params: any) => {
          const bindings: string[] = params.bindings ?? [];
          calls.push(`update ${params.name} [${bindings.join(", ")}]`);
          remote.get(params.name)!.bindings = bindings;
        },
        delete: async (key: any) => {
          calls.push(`delete ${key.name}`);
          remote.delete(key.name);
        },
      });
    const a: BaseResource = new Bound("a", {
      config: { name: "a", path: "/" } as any,
    });
    const b: BaseResource = new Bound("b", {
      config: { name: "b", path: "/" } as any,
    });
    a.contribute({ bindings: [b.outputRef("name")] } as any);
    b.contribute({ bindings: [a.outputRef("name")] } as any);
    const runtime = createRuntime([a, b], "cycle-takeover-replace");
    await runtime.run("cycle-takeover-replace-1");
    expect(calls).toEqual(["create a []", "create b [a]", "update a [b]"]);
    calls.length = 0;

    // b has no record and another path, so its create takes it over and
    // then replaces it. a is the placeholder, and its record depends on b,
    // but a does not block the delete of b.
    await runtime.storeClient.deleteStore({
      definition: durable.resourceStateStore,
      id: runtime.state.storeId("b"),
    });
    remote.get("b")!.path = "/elsewhere/";
    await runtime.run("cycle-takeover-replace-2");

    expect(calls).toEqual(["create b [a]", "delete b", "create b [a]"]);
    expect(remote).toEqual(
      new Map([
        ["a", { path: "/", bindings: ["b"] }],
        ["b", { path: "/", bindings: ["a"] }],
      ]),
    );
    runtime.close();
  });

  it("replaces the placeholder of a cycle", async () => {
    const { worker, bind, calls, remote } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const resources = [a, b];
    const runtime = createRuntime(resources, "cycle-replace-placeholder");
    await runtime.run("cycle-replace-placeholder-1");
    calls.length = 0;

    const nextA = worker("a", "a2");
    const nextB = worker("b");
    bind(nextA, nextB);
    bind(nextB, nextA);
    resources.splice(0, 2, nextA, nextB);
    await runtime.run("cycle-replace-placeholder-2");

    // The first node of the placeholder decides the replace, and creates
    // the replacement without its contributions.
    expect(calls).toEqual([
      "delete a",
      "create a2 []",
      "update b [a2]",
      "update a2 [b]",
    ]);
    expect(remote).toEqual(
      new Map([
        ["a2", ["b"]],
        ["b", ["a2"]],
      ]),
    );
    runtime.close();
  });

  it("replaces a resource that contributes its own output to itself", async () => {
    const { worker, bind, calls, remote } = defineWorkers();
    const a = worker("a");
    bind(a, a);
    const resources = [a];
    const runtime = createRuntime(resources, "cycle-replace-self");
    await runtime.run("cycle-replace-self-1");
    calls.length = 0;

    const nextA = worker("a", "a2");
    bind(nextA, nextA);
    resources.splice(0, 1, nextA);
    await runtime.run("cycle-replace-self-2");

    expect(calls).toEqual(["delete a", "create a2 []", "update a2 [a2]"]);
    expect(remote).toEqual(new Map([["a2", ["a2"]]]));
    runtime.close();
  });

  it("deploys a resource that contributes its own output to itself", async () => {
    const { worker, bind, calls } = defineWorkers();
    const a = worker("a");
    bind(a, a);
    const runtime = createRuntime([a], "cycle-self");

    await runtime.run("cycle-self-1");
    expect(calls).toEqual(["create a []", "update a [a]"]);

    calls.length = 0;
    await runtime.run("cycle-self-2");
    expect(calls).toEqual([]);
    runtime.close();
  });

  it("reports the update of a placeholder that has a record in a dry run", async () => {
    const { worker, bind, calls } = defineWorkers();
    const shared = worker("shared");
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const resources = [shared, a, b];
    const options = { dryRun: false };
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(resources, "cycle-dry-run-placeholder", {
      get dryRun() {
        return options.dryRun;
      },
      emit: (event) => void events.push(event),
    });
    await runtime.run("cycle-dry-run-placeholder-1");
    calls.length = 0;
    events.length = 0;

    const nextA = worker("a");
    const nextB = worker("b");
    bind(nextA, nextB);
    bind(nextA, shared);
    bind(nextB, nextA);
    resources.splice(1, 2, nextA, nextB);
    options.dryRun = true;
    await runtime.run("cycle-dry-run-placeholder-2");

    expect(calls).toEqual([]);
    expect(
      events
        .filter((event) => event.event === "reconciler.deploy.decision")
        .map((event: any) => [event.resourceId, event.decision]),
    ).toEqual([
      ["shared", "noop"],
      ["b", "noop"],
      ["a", "update"],
    ]);
    runtime.close();
  });

  it("keeps the other contributions of a member that refers to a replaced member", async () => {
    const { worker, bind, calls } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    const c = worker("c");
    bind(a, b);
    bind(a, c);
    bind(b, a);
    bind(c, a);
    const resources = [a, b, c];
    const runtime = createRuntime(resources, "cycle-replace-narrow");
    await runtime.run("cycle-replace-narrow-1");
    calls.length = 0;

    const nextA = worker("a");
    const nextB = worker("b");
    const nextC = worker("c", "c2");
    bind(nextA, nextB);
    bind(nextA, nextC);
    bind(nextB, nextA);
    bind(nextC, nextA);
    resources.splice(0, 3, nextA, nextB, nextC);
    await runtime.run("cycle-replace-narrow-2");

    expect(calls).toEqual(["delete c", "create c2 [a]", "update a [b, c2]"]);
    runtime.close();
  });

  it("records only the fixed edges of a placeholder that it created without its contributions", async () => {
    const { worker, bind, failCreate } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const runtime = createRuntime([a, b], "cycle-placeholder-edges");
    failCreate.add("b");

    await expect(runtime.run("cycle-placeholder-edges-1")).rejects.toThrow(
      "create b failed",
    );
    expect(await runtime.state.get("a")).toMatchObject({ dependsOn: [] });

    await runtime.run("cycle-placeholder-edges-2");
    expect(await runtime.state.get("a")).toMatchObject({ dependsOn: ["b"] });
    runtime.close();
  });

  it("replaces a requested member once, though deploy reconciles it in each pass", async () => {
    const { worker, bind, calls } = defineWorkers();
    const a = worker("a");
    const b = worker("b");
    bind(a, b);
    bind(b, a);
    const options: { overrides?: Overrides } = {};
    const runtime = createRuntime([a, b], "cycle-requested", options);
    await runtime.run("cycle-requested-1");
    calls.length = 0;

    options.overrides = {
      replace: [
        {
          id: "b",
          instanceHash: instanceHash(
            "cycle-requested",
            b,
            (await runtime.state.get("b"))!,
          ),
        },
      ],
    };
    await runtime.run("cycle-requested-2");

    // b keeps its name, so a still binds it.
    expect(calls).toEqual(["delete b", "create b [a]"]);
    runtime.close();
  });
});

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
    const Generated = resource({ type, provider: "test" })
      // Cast: see "reads a create interrupted before its outcome was
      // recorded instead of creating again".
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
    const Api = resource({ type: "test/durable/name-find", provider: "test" })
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
      provider: "test",
    })
      // Cast: see "reads a create interrupted before its outcome was
      // recorded instead of creating again".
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

describe("create-first replacement", () => {
  /**
   * A bus, a rule on it and a function, whose names deploy generates, and a
   * permission on the rule, whose name comes from config. A bus or a rule
   * can't change its `path`, and a rule or a permission can't change its
   * parent. The provider refuses to delete a bus that a rule names as its
   * parent, as AWS does. Each call is recorded with a label for the name,
   * such as `bus#2` for the second bus.
   */
  function defineNamedWorld() {
    const calls: string[] = [];
    const live = new Map<string, Record<string, unknown>>();
    const labels = new Map<string, string>();
    const control: {
      beforeCreate?: (params: any) => Promise<void>;
      failCreate?: (params: any) => Error | undefined;
      failRead?: () => Error | undefined;
      failUpdate?: (params: any) => Error | undefined;
      beforeDelete?: (label: string) => Promise<void>;
      failDelete?: (label: string) => Error | undefined;
    } = {};
    const label = (name: string) => {
      const known = labels.get(name);
      if (known) return known;
      const base = name.match(/^shop--prod--(.+)-[0-9a-f]{8}$/)?.[1];
      const next = base
        ? `${base}#${[...labels.values()].filter((l) => l.startsWith(`${base}#`)).length + 1}`
        : name;
      labels.set(name, next);
      return next;
    };
    const operations = (blocks: boolean) => ({
      create: async (params: any) => {
        await control.beforeCreate?.(params);
        const error = control.failCreate?.(params);
        if (error) throw error;
        if (live.has(params.name)) {
          throw new ResourceAlreadyExistsError(`${params.name} exists`);
        }
        if (params.parent && !live.has(params.parent)) {
          throw new Error(`${label(params.parent)} does not exist`);
        }
        live.set(params.name, { ...params, blocks });
        calls.push(`create ${label(params.name)}`);
      },
      read: async (key: any) => {
        const error = control.failRead?.();
        if (error) throw error;
        const found = live.get(key.name);
        if (!found) throw new ResourceNotFoundError(`${key.name} not found`);
        const { blocks: _, ...params } = found;
        return params;
      },
      update: async (_key: any, _patch: any, params: any) => {
        const error = control.failUpdate?.(params);
        if (error) throw error;
        live.set(params.name, { ...params, blocks });
        calls.push(`update ${label(params.name)}`);
      },
      delete: async (key: any) => {
        await control.beforeDelete?.(label(key.name));
        const error = control.failDelete?.(label(key.name));
        if (error) throw error;
        const users = [...live.values()].filter(
          (user) => user.blocks && user.parent === key.name,
        );
        if (users.length > 0) {
          throw new Error(`${label(key.name)} is in use`);
        }
        live.delete(key.name);
        calls.push(`delete ${label(key.name)}`);
      },
    });
    const name = (generated: boolean) => ({
      presence: "required",
      propertyType: "param",
      primaryKey: true,
      value: v.string(),
      ...(generated ? { physicalName: { maxLength: 64 } } : {}),
    });
    const path = {
      presence: "optional",
      propertyType: "param",
      immutable: true,
      value: v.string(),
    };
    // Cast: a resource declared without API types constrains every schema
    // key to be a key of an `any` API schema, which no named key satisfies.
    const Bus = resource({ type: "test/durable/named-bus", provider: "test" })
      .defineSchema({ name: name(true), path } as any)
      .defineOperations(operations(false) as any);
    const defineChild = (
      type: ResourceType,
      opts: {
        generated: boolean;
        immutableParent: boolean;
        blocksDeleteOf?: ResourceType[];
      },
    ) =>
      resource({ type, provider: "test", blocksDeleteOf: opts.blocksDeleteOf })
        .defineSchema({
          name: name(opts.generated),
          path,
          parent: {
            presence: "required",
            propertyType: "param",
            immutable: opts.immutableParent,
            value: v.string(),
          },
        } as any)
        .defineOperations(operations(Boolean(opts.blocksDeleteOf)) as any)
        .requireDependencies<{ parent: BaseResource }>()
        .deriveParams(({ deps }) => ({
          parent: (deps.parent.output as any).name,
        }));
    // The rule lists the bus in blocksDeleteOf, as on AWS. A create-first
    // replace of the bus doesn't use it.
    const Rule = defineChild("test/durable/named-rule", {
      generated: true,
      immutableParent: true,
      blocksDeleteOf: [Bus.type],
    });
    const Permission = defineChild("test/durable/named-permission", {
      generated: false,
      immutableParent: true,
    });
    const Fn = defineChild("test/durable/named-fn", {
      generated: true,
      immutableParent: false,
    });
    // The bus class after it has lost its physicalName param. Its name
    // comes from config, so a replace of it deletes first.
    const PlainBus = resource({ type: Bus.type, provider: "test" })
      .defineSchema({ name: name(false), path } as any)
      .defineOperations(operations(false) as any);
    return { calls, live, label, control, Bus, PlainBus, Rule, Permission, Fn };
  }

  type NamedWorld = ReturnType<typeof defineNamedWorld>;

  function declareBus(world: NamedWorld, busPath: string) {
    const bus = new world.Bus("bus", { config: { path: busPath } as any });
    const fn = new world.Fn("fn", {
      config: {} as any,
      dependencies: { parent: bus },
    });
    return [bus, fn];
  }

  function declareAll(world: NamedWorld, busPath: string) {
    const [bus, fn] = declareBus(world, busPath);
    const rule = new world.Rule("rule", {
      config: {} as any,
      dependencies: { parent: bus! },
    });
    const permission = new world.Permission("permission", {
      config: { name: "permission" } as any,
      dependencies: { parent: rule },
    });
    return [bus!, rule, permission, fn!];
  }

  const replaceDecisions = (events: ReconcilerEvent[]) =>
    Object.fromEntries(
      events
        .filter(
          (event) =>
            event.event === "reconciler.deploy.decision" &&
            event.decision === "replace",
        )
        .map((event: any) => [event.resourceId, event.replaceOrder]),
    );

  const retiredNames = async (
    runtime: ReturnType<typeof createRuntime>,
    world: NamedWorld,
    id: string,
  ) =>
    ((await runtime.state.get(id))?.retired ?? []).map((instance) =>
      world.label(instance.params.name as string),
    );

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

describe("refs that add no dependency", () => {
  /**
   * A Worker whose `name` deploy generates. `bindings` and `sources` are
   * collected. The provider keeps one Worker per name.
   */
  function defineWorker(type: ResourceType) {
    const remote = new Map<string, Record<string, unknown>>();
    const calls: string[] = [];
    const Worker = resource({ type, provider: "test" })
      // Cast: see "reads a create interrupted before its outcome was
      // recorded instead of creating again".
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
          value: v.array(v.unknown()),
          collect: (items: unknown[][]) => items.flat(),
        },
        sources: {
          propertyType: "param",
          presence: "optional",
          value: v.array(v.string()),
          // A ~state ref to a target with no record resolves to undefined.
          collect: (items: (string | undefined)[][]) =>
            items.flat().filter((name) => name !== undefined),
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          calls.push(`create:${params.name}`);
          remote.set(params.name, { ...params });
        },
        update: async (_key: any, _patch: any, params: any) => {
          calls.push(`update:${params.name}`);
          remote.set(params.name, { ...params });
        },
        delete: async (key: any) => {
          calls.push(`delete:${key.name}`);
          remote.delete(key.name);
        },
      });
    const worker = (id: string, path = "/"): BaseResource =>
      new Worker(id, { config: { path } as any });
    return { worker, remote, calls };
  }

  const nameOf = async (
    runtime: ReturnType<typeof createRuntime>,
    id: string,
  ) => (await runtime.state.get(id))!.params.name as string;

  describe("a ref to the resource's own physicalName param", () => {
    const bindSelf = (self: BaseResource) => {
      self.contribute({
        bindings: [{ name: "SELF", service: self.outputRef("name") }],
      } as any);
      return self;
    };

    it("creates the resource once, with its generated name in the other param", async () => {
      const { worker, remote, calls } = defineWorker("test/durable/self-name");
      const runtime = createRuntime(
        [bindSelf(worker("worker:api"))],
        "self-name",
      );

      await runtime.run("deploy-1");

      const name = await nameOf(runtime, "worker:api");
      expect(name).toMatch(/^shop--prod--worker-api-[0-9a-f]{8}$/);
      expect(calls).toEqual([`create:${name}`]);
      expect(remote.get(name)).toEqual({
        name,
        path: "/",
        bindings: [{ name: "SELF", service: name }],
      });

      await runtime.run("deploy-2");
      expect(calls).toEqual([`create:${name}`]);
      runtime.close();
    });

    it("gives the other param the new name of a replacement", async () => {
      const { worker, remote, calls } = defineWorker(
        "test/durable/self-name-replace",
      );
      const resources = [bindSelf(worker("worker:api"))];
      const runtime = createRuntime(resources, "self-name-replace");

      await runtime.run("deploy-1");
      const first = await nameOf(runtime, "worker:api");
      resources[0] = bindSelf(worker("worker:api", "/new/"));
      await runtime.run("deploy-2");

      const second = await nameOf(runtime, "worker:api");
      expect(second).not.toBe(first);
      expect(calls).toEqual([
        `create:${first}`,
        `create:${second}`,
        `delete:${first}`,
      ]);
      expect(remote.get(second)).toMatchObject({
        bindings: [{ name: "SELF", service: second }],
      });
      runtime.close();
    });

    it("fills in the name when a resumed deploy takes the params from the params step", async () => {
      const { worker, remote, calls } = defineWorker(
        "test/durable/self-name-replay",
      );
      const runtime = createRuntime(
        [bindSelf(worker("worker:api"))],
        "self-name-replay",
        {
          crashAfterStep: `notation:deploy:${encodeURIComponent("worker:api")}:params`,
        },
      );

      await expect(runtime.run("deploy-1")).rejects.toThrow(
        "simulated process crash",
      );
      await runtime.run("deploy-1");

      const name = await nameOf(runtime, "worker:api");
      expect(calls).toEqual([`create:${name}`]);
      expect(remote.get(name)).toMatchObject({
        bindings: [{ name: "SELF", service: name }],
      });
      runtime.close();
    });
  });

  describe("a ~state ref", () => {
    it("resolves to nothing when the target has no record, then to the recorded output, with no dependency", async () => {
      const { worker, remote, calls } = defineWorker("test/durable/state-ref");
      const host = worker("worker:host");
      const binder = worker("worker:binder");
      binder.contribute({
        bindings: [{ name: "HOST", service: host.outputRef("name") }],
      } as any);
      host.contribute({
        sources: [binder["~state"].outputRef("name")],
      } as any);
      const runtime = createRuntime([host, binder], "state-ref");

      await runtime.run("deploy-1");

      const hostName = await nameOf(runtime, "worker:host");
      const binderName = await nameOf(runtime, "worker:binder");
      expect(calls).toEqual([`create:${hostName}`, `create:${binderName}`]);
      expect(remote.get(hostName)).toEqual({
        name: hostName,
        path: "/",
        sources: [],
      });
      expect(await runtime.state.get("worker:host")).toMatchObject({
        dependsOn: [],
      });

      await runtime.run("deploy-2");

      expect(calls.slice(2)).toEqual([`update:${hostName}`]);
      expect(remote.get(hostName)).toMatchObject({ sources: [binderName] });
      runtime.close();
    });

    it("reads the record as it was at the start of the deploy, after the target is replaced", async () => {
      const { worker, remote } = defineWorker("test/durable/state-ref-start");
      const reader = (binder: BaseResource) => {
        const host = worker("worker:host");
        host.dependOn(binder);
        host.contribute({
          sources: [binder["~state"].outputRef("name")],
        } as any);
        return host;
      };
      const binder = worker("worker:binder");
      const resources = [binder, reader(binder)];
      const runtime = createRuntime(resources, "state-ref-start");

      await runtime.run("deploy-1");
      const hostName = await nameOf(runtime, "worker:host");
      const first = await nameOf(runtime, "worker:binder");
      expect(remote.get(hostName)).toMatchObject({ sources: [] });

      const replaced = worker("worker:binder", "/new/");
      resources.splice(0, 2, replaced, reader(replaced));
      await runtime.run("deploy-2");
      const second = await nameOf(runtime, "worker:binder");
      expect(second).not.toBe(first);
      expect(remote.get(hostName)).toMatchObject({ sources: [first] });

      await runtime.run("deploy-3");
      expect(remote.get(hostName)).toMatchObject({ sources: [second] });
      runtime.close();
    });

    it("reads the outputs that a resumed deploy recorded at its start", async () => {
      const type = "test/durable/state-ref-replay";
      const { worker, remote } = defineWorker(type);
      const host = worker("worker:host");
      const binder = worker("worker:binder");
      host.contribute({
        sources: [binder["~state"].outputRef("name")],
      } as any);
      const runtime = createRuntime([host, binder], "state-ref-replay", {
        crashAfterStep: "notation:recorded-outputs",
      });
      const hostName = "shop--prod--worker-host-1a2b3c4d";
      const binderName = "shop--prod--worker-binder-5e6f7a8b";
      const write = (id: string, name: string, output = { name }) =>
        runtime.storeClient
          .store(durable.resourceStateStore, runtime.state.storeId(id))
          .update(() => ({
            ...resourceStateRecord(id),
            type,
            params: { name, path: "/" },
            output,
          }));
      await write("worker:host", hostName);
      await write("worker:binder", binderName);

      await expect(runtime.run("deploy-1")).rejects.toThrow(
        "simulated process crash",
      );
      // A record that changes after the deploy read the outputs.
      await write("worker:binder", binderName, { name: "renamed" });
      await runtime.run("deploy-1");

      expect(remote.get(hostName)).toMatchObject({ sources: [binderName] });
      runtime.close();
    });
  });
});

describe("requested replace", () => {
  /**
   * Queues with generated names, so a replace creates first, and a mirror
   * that takes its target's name. `beforeUpdate` runs at the start of each
   * update.
   */
  function defineQueues(beforeUpdate?: () => Promise<void>) {
    const calls: string[] = [];
    const Queue = resource({ type: "test/durable/requested", provider: "test" })
      // Cast: a resource declared without API types constrains every schema
      // key to be a key of an `any` API schema, which no named key satisfies.
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
          physicalName: { maxLength: 64 },
        },
        target: {
          presence: "optional",
          propertyType: "param",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          calls.push(`create ${params.name.replace(/-[0-9a-f]{8}$/, "")}`);
        },
        update: async (_key: any, patch: any) => {
          await beforeUpdate?.();
          calls.push(`update ${Object.keys(patch).join(",")}`);
        },
        delete: async (key: any) => {
          calls.push(`delete ${key.name.replace(/-[0-9a-f]{8}$/, "")}`);
        },
      });
    const orders = new Queue("orders", { config: {} as any });
    const mirror = new Queue("mirror", { config: {} as any });
    (mirror.config as any).target = orders.outputRef("name");
    return { calls, resources: [orders, mirror], orders, Queue };
  }

  async function deployed(deploymentId: string) {
    const queues = defineQueues();
    const options: {
      overrides?: Overrides;
      emit?: (event: ReconcilerEvent) => void;
    } = {};
    const runtime = createRuntime(queues.resources, deploymentId, options);
    await runtime.run(`${deploymentId}-1`);
    queues.calls.length = 0;
    const hash = instanceHash(
      deploymentId,
      queues.orders,
      (await runtime.state.get("orders"))!,
    );
    return { ...queues, runtime, options, hash };
  }

  it("replaces an unchanged resource create-first and updates its dependent, and a deploy without the flag replaces nothing", async () => {
    const { calls, runtime, options, hash } = await deployed("requested");
    const before = await runtime.state.get("orders");
    const events: ReconcilerEvent[] = [];
    options.emit = (event) => void events.push(event);
    options.overrides = {
      replace: [{ id: "orders", instanceHash: hash }],
    };

    await runtime.run("requested-2");

    expect(calls).toEqual([
      "create shop--prod--orders",
      "update target",
      "delete shop--prod--orders",
    ]);
    const after = await runtime.state.get("orders");
    expect(after!.params.name).not.toBe(before!.params.name);
    expect(await runtime.state.get("mirror")).toMatchObject({
      params: { target: after!.params.name },
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        event: "reconciler.deploy.decision",
        resourceId: "orders",
        decision: "replace",
        replaceFields: [{ requested: true, known: true }],
        replaceOrder: "create-first",
      }),
    );

    calls.length = 0;
    options.overrides = undefined;
    await runtime.run("requested-3");
    expect(calls).toEqual([]);
    runtime.close();
  });

  it("fails before any change without the hash, or with a hash that does not match", async () => {
    const { calls, runtime, options, hash } = await deployed("requested-hash");

    options.overrides = { replace: [{ id: "orders" }] };
    await expect(runtime.run("requested-hash-2")).rejects.toThrow(
      "--replace orders has no instance hash.",
    );
    options.overrides = {
      replace: [{ id: "orders", instanceHash: "00000000" }],
    };
    await expect(runtime.run("requested-hash-3")).rejects.toThrow(
      `orders has the instance hash ${hash} in this stage, not 00000000.`,
    );
    expect(calls).toEqual([]);
    runtime.close();
  });

  it("fails a wrong hash with its own message on a class that refuses the replace", async () => {
    const Bucket = resource({
      type: "test/durable/protected",
      provider: "test",
    })
      // Cast: as in `defineQueues`.
      .defineSchema({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async () => undefined,
        delete: async () => undefined,
        rejectChange: (_previous: any, _desired: any, context: any) =>
          context.requested ? "Replacing this bucket deletes it." : undefined,
      });
    const bucket = new Bucket("bucket", { config: { name: "b" } as any });
    const options: { overrides?: Overrides } = {};
    const runtime = createRuntime([bucket], "requested-protected", options);
    await runtime.run("requested-protected-1");

    options.overrides = {
      replace: [{ id: "bucket", instanceHash: "00000000" }],
    };
    await expect(runtime.run("requested-protected-2")).rejects.toThrow(
      /^bucket has the instance hash [0-9a-f]{8} in this stage, not 00000000\.$/,
    );
    runtime.close();
  });

  it("checks the hash inside the hold, so a deploy that waited with the same request fails", async () => {
    let block = false;
    let unblock!: () => void;
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    let started!: () => void;
    const updateStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { calls, resources, orders, Queue } = defineQueues(async () => {
      if (!block) return;
      block = false;
      started();
      await blocked;
    });
    // Deployed before orders, which depends on it, so that the first deploy
    // still has the deployment hold while orders still has its first
    // instance.
    const early = new Queue("early", { config: {} as any });
    orders.dependOn(early);
    const deploymentId = "requested-concurrent";
    const options: { overrides?: Overrides } = {};
    const runtime = createRuntime([early, ...resources], deploymentId, options);
    await runtime.run(`${deploymentId}-1`);
    calls.length = 0;
    const hash = instanceHash(
      deploymentId,
      orders,
      (await runtime.state.get("orders"))!,
    );
    options.overrides = { replace: [{ id: "orders", instanceHash: hash }] };
    (early.config as any).target = "elsewhere";

    block = true;
    const first = runtime.run(`${deploymentId}-a`);
    await updateStarted;
    await runtime.run(`${deploymentId}-b`);
    unblock();
    await first;

    const replaced = instanceHash(
      deploymentId,
      orders,
      (await runtime.state.get("orders"))!,
    );
    await expect(runtime.run(`${deploymentId}-b`)).rejects.toThrow(
      `orders has the instance hash ${replaced} in this stage, not ${hash}.`,
    );
    expect(calls).toEqual([
      "update target",
      "create shop--prod--orders",
      "update target",
      "delete shop--prod--orders",
    ]);
    runtime.close();
  });

  it("gives a stage's hash only to that stage", async () => {
    const dev = await deployed("shop:dev");
    const prod = await deployed("shop:prod");

    expect(dev.hash).not.toBe(prod.hash);
    prod.options.overrides = {
      replace: [{ id: "orders", instanceHash: dev.hash }],
    };
    await expect(prod.runtime.run("shop:prod-2")).rejects.toThrow(
      `orders has the instance hash ${prod.hash} in this stage, not ${dev.hash}.`,
    );
    dev.runtime.close();
    prod.runtime.close();
  });

  it("takes the same decisions when an execution resumes after the replacement was created", async () => {
    const queues = defineQueues();
    const deploymentId = "requested-resume";
    const options: { overrides?: Overrides; crashAfterStep?: string } = {};
    const runtime = createRuntime(queues.resources, deploymentId, {
      ...options,
      crashAfterStep:
        "notation:deploy:orders:replace:create:create:remote:effect:0",
      get overrides() {
        return options.overrides;
      },
    });
    await runtime.run("requested-resume-1");
    queues.calls.length = 0;
    options.overrides = {
      replace: [
        {
          id: "orders",
          instanceHash: instanceHash(
            deploymentId,
            queues.orders,
            (await runtime.state.get("orders"))!,
          ),
        },
      ],
    };

    await expect(runtime.run("requested-resume-2")).rejects.toThrow(
      "simulated process crash",
    );
    expect(queues.calls).toEqual(["create shop--prod--orders"]);
    await runtime.run("requested-resume-2");

    expect(queues.calls).toEqual([
      "create shop--prod--orders",
      "update target",
      "delete shop--prod--orders",
    ]);
    runtime.close();
  });

  /**
   * A delete-first bucket whose class refuses a replace, and a binding whose
   * records block the bucket's delete, whose class also refuses a replace.
   */
  function defineBuckets() {
    const calls: string[] = [];
    const refuse = (_previous: any, _desired: any, context: any) =>
      context.replace ? "Replacing this deletes data." : undefined;
    const Bucket = resource({
      type: "test/durable/requested-bucket",
      provider: "test",
    })
      // Cast: as in `defineQueues`.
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
          calls.push(`create bucket ${params.name}`);
        },
        delete: async (key: any) => {
          calls.push(`delete bucket ${key.name}`);
        },
        rejectChange: refuse,
      });
    const Binding = resource({
      type: "test/durable/requested-binding",
      provider: "test",
      blocksDeleteOf: [Bucket.type],
    })
      // Cast: as in `defineQueues`.
      .defineSchema({
        bucket: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async (params: any) => {
          calls.push(`create binding ${params.bucket}`);
        },
        delete: async (key: any) => {
          calls.push(`delete binding ${key.bucket}`);
        },
        rejectChange: refuse,
      });
    const bucket = new Bucket("bucket", { config: { name: "b" } as any });
    const binding = new Binding("binding", {
      config: { bucket: bucket.outputRef("name") } as any,
    });
    return { calls, bucket, binding };
  }

  async function targets(
    runtime: ReturnType<typeof createRuntime>,
    deploymentId: string,
    resources: BaseResource[],
  ) {
    return Promise.all(
      resources.map(async (resource) => ({
        id: resource.id,
        instanceHash: instanceHash(
          deploymentId,
          resource,
          (await runtime.state.get(resource.id))!,
        ),
      })),
    );
  }

  it("replaces delete-first a resource whose class refuses the replace, with --override-loss-protection", async () => {
    const { calls, bucket } = defineBuckets();
    const deploymentId = "requested-override";
    const options: { overrides?: Overrides } = {};
    const runtime = createRuntime([bucket], deploymentId, options);
    await runtime.run(`${deploymentId}-1`);
    calls.length = 0;
    const replace = await targets(runtime, deploymentId, [bucket]);

    options.overrides = { replace };
    await expect(runtime.run(`${deploymentId}-2`)).rejects.toThrow(
      "bucket: Replacing this deletes data. To replace it, pass --override-loss-protection bucket with --replace.",
    );
    expect(calls).toEqual([]);

    options.overrides = { replace, overrideLossProtection: ["bucket"] };
    await runtime.run(`${deploymentId}-3`);
    expect(calls).toEqual(["delete bucket b", "create bucket b"]);
    runtime.close();
  });

  it("deletes a requested dependent that blocks the delete of another replaced resource, and creates it again once", async () => {
    const { calls, bucket, binding } = defineBuckets();
    const deploymentId = "requested-blocking";
    const options: { overrides?: Overrides } = {};
    const runtime = createRuntime([bucket, binding], deploymentId, options);
    await runtime.run(`${deploymentId}-1`);
    calls.length = 0;
    const replace = await targets(runtime, deploymentId, [bucket, binding]);

    // The binding's own refusal, with the flag that overrides it.
    options.overrides = { replace, overrideLossProtection: ["bucket"] };
    await expect(runtime.run(`${deploymentId}-2`)).rejects.toThrow(
      "binding: Replacing this deletes data. To replace it, pass --override-loss-protection binding with --replace.",
    );
    expect(calls).toEqual([]);

    options.overrides = {
      replace,
      overrideLossProtection: ["bucket", "binding"],
    };
    await runtime.run(`${deploymentId}-3`);
    expect(calls).toEqual([
      "delete binding b",
      "delete bucket b",
      "create bucket b",
      "create binding b",
    ]);
    runtime.close();
  });
});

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
    const Resource = resource({ type: type as ResourceType, provider: "test" })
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

  it("creates a resource that a cascade deleted when its dependency is still as it was", async () => {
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
      create: async (params: any) => {
        live.set(params.name, params);
        calls.push(`create ${params.name}`);
      },
      delete: async (key: any) => {
        if (failDelete && key.name === "bus") {
          throw new Error("delete bus refused");
        }
        live.delete(key.name);
        calls.push(`delete ${key.name}`);
      },
    };
    const Bus = resource({ type: blocksType, provider: "test" })
      .defineSchema(schema)
      .defineOperations(ops as any);
    const Rule = resource({
      type: "test/durable/graph-exception-rule" as ResourceType,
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

    // The bus is replaced delete-first, so the rule is deleted first. Then
    // the delete of the bus fails, so the bus keeps its record, and the rule
    // is created again on it.
    resources.splice(0, 2, ...declare("/new/"));
    failDelete = true;
    await expect(runtime.run("deploy-2")).rejects.toThrow("delete bus refused");

    expect(calls).toEqual(["delete rule", "create rule"]);
    expect(await runtime.state.get("rule")).toMatchObject({
      params: { parent: "bus" },
    });
    runtime.close();
  });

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
    const Bus = resource({ type: blocksType, provider: "test" })
      .defineSchema(schema)
      .defineOperations(ops as any);
    const Rule = resource({
      type: "test/durable/graph-exception-replay-rule" as ResourceType,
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
    const Bus = resource({ type: busType, provider: "test" })
      .defineSchema(schema)
      .defineOperations(ops as any);
    const Rule = resource({
      type: "test/durable/graph-takeover-rule" as ResourceType,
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
      "Cannot replace bus in this deploy: it is replaced by deleting it first, and rule blocks that delete.",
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

describe("investigation: cascade through a retired instance whose edge code reversed", () => {
  it("creates both resources when D's edge to Y is reversed and both are replaced", async () => {
    const live = new Map<string, any>();
    const calls: string[] = [];
    const ops = (blocks: boolean) => ({
      create: async (params: any) => {
        if (params.parent && !live.has(params.parent)) {
          throw new Error(
            `create ${params.name}: ${params.parent} does not exist`,
          );
        }
        live.set(params.name, { ...params, blocks });
        calls.push(`create ${params.name}`);
      },
      read: async (key: any) => {
        const found = live.get(key.name);
        if (!found) throw new ResourceNotFoundError(`${key.name} not found`);
        const { blocks: _, ...params } = found;
        return params;
      },
      update: async (_key: any, _patch: any, params: any) => {
        live.set(params.name, { ...params, blocks });
        calls.push(`update ${params.name}`);
      },
      delete: async (key: any) => {
        const users = [...live.values()].filter(
          (u) => u.blocks && u.parent === key.name,
        );
        if (users.length) {
          throw new Error(
            `${key.name} is in use by ${users.map((u) => u.name)}`,
          );
        }
        live.delete(key.name);
        calls.push(`delete ${key.name}`);
      },
    });
    const schema = (generated: boolean) =>
      ({
        name: {
          presence: "required",
          propertyType: "param",
          primaryKey: true,
          value: v.string(),
          ...(generated ? { physicalName: { maxLength: 64 } } : {}),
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
      }) as any;
    const yType = "test/investigate/y" as ResourceType;
    const dType = "test/investigate/d" as ResourceType;
    // Y is replaced delete-first; D create-first, and D blocks Y's delete.
    const Y = resource({ type: yType, provider: "test" })
      .defineSchema(schema(false))
      .defineOperations(ops(false) as any);
    const D = resource({
      type: dType,
      provider: "test",
      blocksDeleteOf: [yType],
    })
      .defineSchema(schema(true))
      .defineOperations(ops(true) as any);
    const withParent = (C: any) =>
      C.requireDependencies().deriveParams(({ deps }: any) => ({
        parent: deps.parent.output.name,
      }));
    const YOnD = withParent(
      resource({ type: yType, provider: "test" })
        .defineSchema(schema(false))
        .defineOperations(ops(false) as any),
    );
    const DOnY = withParent(
      resource({ type: dType, provider: "test", blocksDeleteOf: [yType] })
        .defineSchema(schema(true))
        .defineOperations(ops(true) as any),
    );

    const y1 = new Y("y", { config: { name: "y", path: "/" } as any });
    const d1 = new DOnY("d", {
      config: { path: "/" } as any,
      dependencies: { parent: y1 },
    });
    const resources: BaseResource[] = [y1, d1];
    const runtime = createRuntime(resources, "investigate-reversal");
    await runtime.run("deploy-1");

    // The code reverses the edge, and a change to `path` replaces both.
    const d2 = new D("d", { config: { path: "/new" } as any });
    const y2 = new YOnD("y", {
      config: { name: "y", path: "/new" } as any,
      dependencies: { parent: d2 },
    });
    resources.splice(0, resources.length, d2, y2);
    calls.length = 0;
    await expect(runtime.run("deploy-2")).resolves.toBeDefined();

    // d's replacement is created first, then its retired instance, which
    // uses y, is deleted before y is replaced.
    expect(calls).toEqual([
      expect.stringMatching(/^create shop--prod--d-/),
      expect.stringMatching(/^delete shop--prod--d-/),
      "delete y",
      "create y",
    ]);
    calls.length = 0;
    await runtime.run("deploy-3");
    expect(calls).toEqual([]);
    runtime.close();
  });
});

function createRuntime(
  resources: BaseResource[],
  deploymentId: string,
  options: {
    maxOperationAttempts?: number;
    crashAfterStep?: string;
    /**
     * Fails the effect settle with this number, from 1, as if the process
     * died after perform.
     */
    failSettle?: number;
    registry?: ResourceRegistry;
    driftDetection?: boolean;
    dryRun?: boolean;
    emit?: (event: ReconcilerEvent) => void;
    overrides?: Overrides;
    /** How long a lease on the deployment hold lasts. */
    leaseDuration?: number;
    /** How often each execution's lease is renewed. */
    renewInterval?: number;
    /** The concurrency limit of deploy's and destroy's graphs. */
    concurrency?: number;
  } = {},
) {
  const database = createSqliteDb({ path: ":memory:" });
  let skew = 0;
  const sqliteRuntime = new SqliteRuntime(database, {
    clock: () => Date.now() + skew,
  });
  // Each delivery runs as a process of its own, and a simulated crash stops
  // the whole process, not only the branch of the graph that crashed.
  const processes = createProcessCrash();
  const runtime: Runtime = {
    clock: sqliteRuntime.clock,
    executions: processes.wrap(sqliteRuntime.executions),
    effects: processes.wrap(
      options.failSettle
        ? failSettle(sqliteRuntime.effects, options.failSettle, processes)
        : sqliteRuntime.effects,
    ),
    heap: processes.wrap(
      options.crashAfterStep
        ? new CrashAfterWriteHeap(
            sqliteRuntime.heap,
            options.crashAfterStep,
            processes,
          )
        : sqliteRuntime.heap,
    ),
    stores: processes.wrap(sqliteRuntime.stores),
    joins: processes.wrap(sqliteRuntime.joins),
  };
  const storeClient = runtime.stores;
  const state = new durable.DurableStateBackend(storeClient, deploymentId);
  const leaseDuration =
    options.leaseDuration ?? durable.DEPLOYMENT_HOLD_LEASE_DURATION;
  // One lease for each execution, as if each ran in its own process.
  const leases = new Map<string, durable.DeploymentHoldLease>();
  const leaseOf = (executionId: string) => {
    let lease = leases.get(executionId);
    if (!lease) {
      // The lease outlives a crash until `abandon` stops it.
      lease = durable.keepDeploymentHold({
        storeClient: sqliteRuntime.stores,
        deploymentId,
        executionId,
        duration: leaseDuration,
        renewInterval: options.renewInterval,
        clock: sqliteRuntime.clock,
      });
      leases.set(executionId, lease);
    }
    return lease;
  };
  const deploy = workflow(async function* (step, event) {
    yield* durable.deploy(step, {
      executionId: event.executionId,
      resources,
      state,
      lease: leaseOf(event.executionId),
      registry: options.registry,
      driftDetection: options.driftDetection ?? false,
      // Read at execution time, so a test can switch it between runs.
      dryRun: options.dryRun,
      emit: options.emit,
      maxOperationAttempts: options.maxOperationAttempts,
      app: "shop",
      stage: "prod",
      // Read at execution time, as is `dryRun`.
      overrides: options.overrides,
      concurrency: options.concurrency,
    });
  });
  const destroy = workflow(async function* (step, event) {
    yield* durable.destroy(step, {
      executionId: event.executionId,
      resources,
      state,
      lease: leaseOf(event.executionId),
      registry: options.registry,
      emit: options.emit,
      maxOperationAttempts: options.maxOperationAttempts,
      concurrency: options.concurrency,
    });
  });
  const router = createWorkflowRouter({ deploy, destroy });
  const runner = new WorkflowRunner(runtime, { router, logger });

  /**
   * Runs one delivery of the execution, admitting it first if it has no
   * record, and acknowledges the outcome as the dispatcher would. A failed
   * outcome rejects with the recorded error. A delivery that rejects releases
   * its lease, and the test clock skips the redelivery delay so the next
   * call can deliver the execution again.
   */
  async function deliver(workflowId: string, executionId: string) {
    if (!(await runtime.executions.get(executionId))) {
      const admission = await runtime.executions.admit({
        executionId,
        workflowId,
        params: {},
        context: new Map(),
      });
      if (admission.status === "rejected") throw new Error(admission.message);
    }
    const [lease] = await runtime.executions.claimDue({
      limit: 1,
      duration: 60_000,
      filter: { executionIds: [executionId] },
    });
    if (!lease) throw new Error(`Execution ${executionId} is not due`);

    let outcome;
    try {
      outcome = await processes.run(() =>
        runner.run(
          { workflowId, executionId, params: {}, context: new Map() },
          { lease, signal: new AbortController().signal },
        ),
      );
    } catch (error) {
      await runtime.executions.release({ lease });
      skew += REDELIVERY_DELAY_BASE;
      throw error;
    }
    await runtime.executions.acknowledge({ lease, outcome });
    if (outcome.status === "failed") throw outcome.error;
    return outcome;
  }

  return {
    runtime,
    state,
    storeClient,
    database,
    execution(executionId: string) {
      return runtime.executions.get(executionId);
    },
    run(executionId: string) {
      return deliver("deploy", executionId);
    },
    destroy(executionId: string) {
      return deliver("destroy", executionId);
    },
    /** Moves the runtime clock forward, so a suspended step is due. */
    advance(ms: number) {
      skew += ms;
    },
    /** The lease that the process of the execution keeps. */
    lease: leaseOf,
    /**
     * Stops the process of the execution, as a crash does, and moves the
     * clock past the end of its lease.
     */
    async abandon(executionId: string) {
      await leases.get(executionId)?.stop();
      leases.delete(executionId);
      skew += leaseDuration;
    },
    close() {
      for (const lease of leases.values()) void lease.stop();
      database.close();
    },
  };
}

/** Crashes the process after the named step is recorded. */
class CrashAfterWriteHeap implements HeapClient {
  #crashed = false;

  constructor(
    private readonly inner: HeapClient,
    private readonly crashAfterStep: string,
    private readonly crash: ProcessCrash,
  ) {}

  readStep(params: { executionId: string; stepKey: string }) {
    return this.inner.readStep(params);
  }

  recordCancellation(params: Parameters<HeapClient["recordCancellation"]>[0]) {
    return this.inner.recordCancellation(params);
  }

  async writeStep(params: Parameters<HeapClient["writeStep"]>[0]) {
    const result = await this.inner.writeStep(params);
    if (
      !this.#crashed &&
      params.stepKey === this.crashAfterStep &&
      params.done
    ) {
      this.#crashed = true;
      throw this.crash.crash();
    }
    return result;
  }
}

/** Crashes the process at the effect settle with this number, from 1. */
function failSettle(
  inner: EffectClient,
  nth: number,
  crash: ProcessCrash,
): EffectClient {
  let settles = 0;
  return {
    begin: (request) => inner.begin(request),
    watch: (request) => inner.watch(request),
    getEffect: (effectId) => inner.getEffect(effectId),
    settle(request) {
      settles += 1;
      if (settles !== nth) return inner.settle(request);
      return Promise.reject(crash.crash());
    },
  };
}

async function readHolder(
  runtime: ReturnType<typeof createRuntime>,
  deploymentId: string,
) {
  const hold = runtime.storeClient.store(
    durable.deploymentHoldStore,
    deploymentId,
  );
  const { holder } = (await hold.get()).state;
  return typeof holder === "string" ? holder : (holder?.executionId ?? null);
}

function seedResourceState(
  storeClient: StoreClient,
  storeId: string,
  resourceId: string,
) {
  return storeClient
    .store(durable.resourceStateStore, storeId)
    .update(() => resourceStateRecord(resourceId));
}

/**
 * Deletes a resource's store and creates it again at the version it had,
 * returning the new instance ID.
 */
async function recreateResourceState(
  storeClient: StoreClient,
  storeId: string,
  resourceId: string,
) {
  const store = storeClient.store(durable.resourceStateStore, storeId);
  const { version } = await store.get();
  await storeClient.deleteStore({
    definition: durable.resourceStateStore,
    id: storeId,
  });
  for (let written = 0; written < version; written += 1) {
    await store.update(() => ({
      ...resourceStateRecord(resourceId),
      lastOperationAt: "1999-01-01T00:00:00.000Z",
    }));
  }
  return (await store.get()).instanceId;
}

function resourceStateRecord(id: string) {
  return {
    id,
    type: "test/durable/state",
    provider: "test",
    group: null,
    config: {},
    params: {},
    output: {},
    lastOperation: "create" as const,
    lastOperationAt: new Date().toISOString(),
  };
}

describe("errors of Blueprints clients", () => {
  // As a provider's client throws it: `metadata` is its own field, and
  // markError marks it.
  class ProviderError extends Error {
    name = "CloudflareAlreadyExistsError";
    metadata = {
      provider: "Cloudflare",
      call: "POST /accounts/{account_id}/r2/buckets",
      method: "POST",
      path: "/accounts/abc/r2/buckets",
      status: 409,
      code: "10004",
    };
    constructor(message: string) {
      super(message);
      markError(this);
    }
  }

  // The error event reads the error that the step recorded, which is a copy of
  // the error's own enumerable properties.
  it("reports the call that failed with the error event after a step records the error", async () => {
    const Bucket = resource({ type: "test/durable/bucket", provider: "test" })
      .defineSchema({})
      .defineOperations({
        create: async () => {
          throw new Error("could not create the bucket", {
            cause: new ProviderError("The bucket you tried to create exists"),
          });
        },
        delete: async () => undefined,
      });
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime([new Bucket("bucket")], "provider-error", {
      emit: (event) => void events.push(event),
    });

    await runtime.run("provider-error-1").catch(() => undefined);

    expect(events).toContainEqual(
      expect.objectContaining({
        event: "reconciler.operation.lifecycle",
        operation: "create",
        status: "error",
        errorMessage: "could not create the bucket",
        errorCall: {
          provider: "Cloudflare",
          call: "POST /accounts/{account_id}/r2/buckets",
          method: "POST",
          path: "/accounts/abc/r2/buckets",
          status: 409,
          code: "10004",
        },
      }),
    );
    runtime.close();
  });
});
