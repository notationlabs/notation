import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "../helpers/resources";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import type { ReconcilerEvent } from "../../src/events";
import { findReportedError } from "../../src/reported-error";
import {
  RETRY_AFTER_MS,
  PAST_RETRY_MS,
  createRuntime,
} from "../helpers/deployment-runtime";

describe("durable execution and replay", () => {
  it("waits durably for a retryable provider and persists after success", async () => {
    const events: ReconcilerEvent[] = [];
    let attempts = 0;
    const PendingResource = resource({
      type: "test/durable/pending",
      deletes: false,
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
      {
        maxOperationAttempts: 3,
        emit: (event) => {
          events.push(event);
        },
      },
    );

    await expect(runtime.run("wait-execution")).resolves.toMatchObject({
      status: "suspended",
      wakeAt: expect.any(Number),
    });
    expect(attempts).toBe(1);

    await sleep(PAST_RETRY_MS);
    await runtime.run("wait-execution");
    expect(attempts).toBe(2);
    expect(
      events.filter((event) => event.event === "reconciler.operation.waiting"),
    ).toMatchObject([
      {
        attempt: 1,
        resourceId: "pending",
        operation: "create",
        message: "provider is not ready",
      },
    ]);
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
      deletes: false,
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
      deletes: false,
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

  it("creates again, with a warning, after an interrupted create when the resource cannot be looked up", async () => {
    const create = vi.fn(async () => undefined);
    const TestResource = resource({
      type: "test/durable/effect-no-read",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({ create, delete: async () => undefined });
    const events: ReconcilerEvent[] = [];
    const runtime = createRuntime(
      [new TestResource("no-read")],
      "effect-no-read",
      { failSettle: 1, emit: (event) => void events.push(event) },
    );

    await expect(runtime.run("no-read-execution")).rejects.toMatchObject({
      name: "InfrastructureError",
    });
    const repeated = (event: ReconcilerEvent) =>
      event.event === "reconciler.create.repeated";
    expect(events.filter(repeated)).toEqual([]);
    await runtime.run("no-read-execution");
    expect(create).toHaveBeenCalledTimes(2);
    expect(events.filter(repeated)).toEqual([
      {
        level: "warn",
        at: expect.any(String),
        event: "reconciler.create.repeated",
        resourceId: "no-read",
        resourceType: "test/durable/effect-no-read",
      },
    ]);
    expect(await runtime.state.get("no-read")).toMatchObject({ version: 2 });
    runtime.close();
  });

  // A later execution starts from the "creating" record that the first left.
  it.each([
    { name: "no find, so it warns", find: false, warnings: 1 },
    { name: "a find, so it doesn't warn", find: true, warnings: 0 },
  ])(
    "creates again in a later execution over an unfinished create of a class with an assigned key and $name",
    async ({ find, warnings }) => {
      let made = 0;
      const create = vi.fn(async () => ({ remoteId: `remote-${++made}` }));
      const TestResource = resource({
        type: "test/durable/assigned-key",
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
          create,
          ...(find
            ? {
                find: async () => {
                  throw new ResourceNotFoundError("not found");
                },
              }
            : {}),
          delete: async () => undefined,
        } as any);
      const events: ReconcilerEvent[] = [];
      const runtime = createRuntime(
        [new TestResource("assigned")],
        "assigned-key",
        { failSettle: 1, emit: (event) => void events.push(event) },
      );

      await expect(runtime.run("first")).rejects.toMatchObject({
        name: "InfrastructureError",
      });
      await runtime.abandon("first");
      await runtime.run("second");

      expect(create).toHaveBeenCalledTimes(2);
      expect(
        events.filter(({ event }) => event === "reconciler.create.repeated"),
      ).toHaveLength(warnings);
      expect(await runtime.state.get("assigned")).toMatchObject({
        output: { remoteId: "remote-2" },
      });
      runtime.close();
    },
  );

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
      deletes: false,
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
      deletes: false,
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
      deletes: false,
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
      deletes: false,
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
      deletes: false,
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
      deletes: false,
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
      deletes: false,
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
      deletes: false,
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
      deletes: false,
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
