import * as v from "valibot";
import { describe, expect, it, vi } from "vitest";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import {
  createResourceOperation,
  deleteResourceOperation,
  readResourceOperation,
  type OperationEvent,
  type OperationLifecycleEvent,
  type StepRunner,
} from "../src/operations";
import { toEmitStep } from "../src/events";
import { runOperation } from "../src/step-runner";

// Collects the lifecycle events, leaving out a read's warnings.
const collectLifecycle = (events: OperationLifecycleEvent[]) =>
  toEmitStep<OperationEvent>((event) => {
    if (event.event === "reconciler.operation.lifecycle") events.push(event);
  });

function createStepRunnerDouble() {
  const run = vi.fn(async function* <T>(
    _key: string,
    fn: () => T | Promise<T>,
  ): AsyncGenerator<unknown, T, unknown> {
    return await fn();
  });

  const delay = vi.fn(async function* (
    _key: string,
    _ms: number,
  ): AsyncGenerator<unknown, void, unknown> {
    return;
  });

  const effect = vi.fn(async function* (
    _key: string,
    descriptor: { effectId: string; perform(id: string): Promise<unknown> },
  ): AsyncGenerator<unknown, unknown, unknown> {
    return await descriptor.perform(descriptor.effectId);
  });

  // vi.fn erases the generic, so the seam's signature is restored here.
  const runner: StepRunner = {
    run: run as unknown as StepRunner["run"],
    effect: effect as unknown as StepRunner["effect"],
    delay: delay as unknown as StepRunner["delay"],
    scope: () => runner,
  };

  return runner;
}

describe("operation workflows", () => {
  it("create performs create + read-after-create + state persistence", async () => {
    const step = createStepRunnerDouble();
    const events: OperationLifecycleEvent[] = [];
    const persist = vi.fn(async function* () {});

    let createAttempts = 0;
    const createMock = vi.fn(async (_params: unknown, context: unknown) => {
      createAttempts += 1;
      if (createAttempts === 1) {
        expect(context).toBeUndefined();
        throw Object.assign(new Error("retry create"), {
          _tag: "ResourceOperationPendingError",
          retryAfterMs: 25,
          callbackContext: { operationId: "create-123" },
        });
      }
      expect(context).toEqual({ operationId: "create-123" });
      return { remoteId: "abc" };
    });

    const TestResource = resource<{
      Key: {};
      CreateParams: {};
      UpdateParams: {};
      ReadResult: { remoteId: string; status: string };
    }>({ type: "test/service/create", provider: "test" })
      .defineSchema({
        remoteId: {
          propertyType: "computed",
          presence: "required",
          value: v.string(),
        },
        status: {
          propertyType: "computed",
          presence: "required",
          value: v.string(),
        },
      })
      .defineOperations({
        // Cast: an empty schema declares no primary key to return.
        create: createMock as any,
        read: async () => ({ remoteId: "abc", status: "ready" }),
        delete: async () => undefined,
      });

    const testResource = new TestResource("test-create");

    await runOperation(
      createResourceOperation(step, {
        executionId: "test-execution",
        resource: testResource,
        resourceParams: await testResource.getParams(),
        dependsOn: [],
        persist,
        emit: collectLifecycle(events),
      }),
    );

    expect(createAttempts).toBe(2);
    expect(persist).toHaveBeenCalledTimes(2);
    expect(persist).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        lastOperation: "creating",
        params: {},
        output: {},
      }),
      "creating",
    );
    expect(persist).toHaveBeenLastCalledWith({
      id: "test-create",
      group: testResource.group,
      type: TestResource.type,
      provider: "test",
      lastOperation: "create",
      lastOperationAt: expect.any(String),
      config: testResource.config,
      params: {},
      output: { remoteId: "abc", status: "ready" },
      dependsOn: [],
    });
    expect(createMock).toHaveBeenNthCalledWith(
      1,
      await testResource.getParams(),
      undefined,
    );
    expect(createMock).toHaveBeenNthCalledWith(
      2,
      await testResource.getParams(),
      { operationId: "create-123" },
    );
    expect(testResource.output).toEqual({ remoteId: "abc", status: "ready" });
    expect(events.map((event) => `${event.operation}:${event.status}`)).toEqual(
      ["create:start", "read:start", "read:success", "create:success"],
    );
    expect(events[0]).toMatchObject({
      resourceId: "test-create",
      resourceType: TestResource.type,
      event: "reconciler.operation.lifecycle",
    });
  });

  it("read follows pending retry instructions", async () => {
    const step = createStepRunnerDouble();

    let readAttempts = 0;
    const TestResource = resource<{
      Key: {};
      CreateParams: {};
      UpdateParams: {};
      ReadResult: { status: string };
    }>({ type: "test/service/read", provider: "test" })
      .defineSchema({
        status: {
          propertyType: "computed",
          presence: "required",
          value: v.string(),
        },
      })
      .defineOperations({
        create: (async () => ({})) as any,
        read: async (_key, context) => {
          readAttempts += 1;
          if (readAttempts < 3) {
            throw new ResourceOperationPendingError("resource is not ready", {
              retryAfterMs: readAttempts * 10,
              callbackContext: { readAttempts },
            });
          }
          expect(context).toEqual({ readAttempts: 2 });
          return { status: "ready" } as const;
        },
        delete: async () => undefined,
      });

    const testResource = new TestResource("test-read");

    const result = await runOperation(
      readResourceOperation(step, {
        resource: testResource,
        resourceParams: await testResource.getParams(),
        emit: toEmitStep(),
      }),
    );

    expect(readAttempts).toBe(3);
    expect(result).toEqual({ status: "ready" });
    expect(step.delay).toHaveBeenNthCalledWith(
      1,
      "read:remote:retry-delay:0",
      10,
    );
    expect(step.delay).toHaveBeenNthCalledWith(
      2,
      "read:remote:retry-delay:1",
      20,
    );
  });

  it("fails when an operation remains pending past the safety limit", async () => {
    const step = createStepRunnerDouble();
    const read = vi.fn(async () => {
      throw new ResourceOperationPendingError("still pending", {
        retryAfterMs: 10,
      });
    });
    const TestResource = resource({
      type: "test/service/pending-limit",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: (async () => ({})) as any,
        read,
        delete: async () => undefined,
      });

    await expect(
      runOperation(
        readResourceOperation(step, {
          resource: new TestResource("pending-limit"),
          resourceParams: {},
          emit: toEmitStep(),
          maxOperationAttempts: 2,
        }),
      ),
    ).rejects.toThrowError("still pending after 2 attempts");
    expect(read).toHaveBeenCalledTimes(2);
    expect(step.delay).toHaveBeenCalledOnce();
  });

  it("does not infer that not-found after creation is retryable", async () => {
    const step = createStepRunnerDouble();
    const persist = vi.fn(async function* () {});
    const TestResource = resource({
      type: "test/service/eventually-visible",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: (async () => ({})) as any,
        read: async () => {
          throw new ResourceNotFoundError("resource is absent");
        },
        delete: async () => undefined,
      });

    await expect(
      runOperation(
        createResourceOperation(step, {
          executionId: "test-execution",
          resource: new TestResource("eventually-visible"),
          resourceParams: {},
          dependsOn: [],
          persist,
          emit: toEmitStep(),
        }),
      ),
    ).rejects.toThrowError("resource is absent");
    // Only the "creating" record.
    expect(persist).toHaveBeenCalledOnce();
    expect(persist).toHaveBeenCalledWith(
      expect.objectContaining({ lastOperation: "creating" }),
      "creating",
    );
  });

  it("reads a new resource again while it reads as not found, when its class sets readLagsCreate", async () => {
    const step = createStepRunnerDouble();
    const persist = vi.fn(async function* () {});
    let reads = 0;
    const TestResource = resource<{
      Key: {};
      CreateParams: {};
      UpdateParams: {};
      ReadResult: { status: string };
    }>({
      type: "test/service/lagging",
      provider: "test",
      readLagsCreate: true,
    })
      .defineSchema({
        status: {
          propertyType: "computed",
          presence: "required",
          value: v.string(),
        },
      })
      .defineOperations({
        create: (async () => ({})) as any,
        read: async () => {
          reads += 1;
          if (reads < 3) throw new ResourceNotFoundError("resource is absent");
          return { status: "ready" } as const;
        },
        delete: async () => undefined,
      });
    const testResource = new TestResource("lagging");

    await runOperation(
      createResourceOperation(step, {
        executionId: "test-execution",
        resource: testResource,
        resourceParams: {},
        dependsOn: [],
        persist,
        emit: toEmitStep(),
      }),
    );

    expect(reads).toBe(3);
    expect(step.delay).toHaveBeenCalledTimes(2);
    expect(step.delay).toHaveBeenCalledWith("read:remote:retry-delay:0", 2_000);
    expect(testResource.output).toEqual({ status: "ready" });
    expect(persist).toHaveBeenLastCalledWith(
      expect.objectContaining({ lastOperation: "create" }),
    );
  });

  it("fails the create of a resource whose class sets readLagsCreate when it reads as not found at every attempt", async () => {
    const step = createStepRunnerDouble();
    const read = vi.fn(async () => {
      throw new ResourceNotFoundError("resource is absent");
    });
    const TestResource = resource({
      type: "test/service/never-visible",
      provider: "test",
      readLagsCreate: true,
    })
      .defineSchema({})
      .defineOperations({
        create: (async () => ({})) as any,
        read,
        delete: async () => undefined,
      });

    await expect(
      runOperation(
        createResourceOperation(step, {
          executionId: "test-execution",
          resource: new TestResource("never-visible"),
          resourceParams: {},
          dependsOn: [],
          persist: vi.fn(async function* () {}),
          emit: toEmitStep(),
          maxOperationAttempts: 3,
        }),
      ),
    ).rejects.toThrowError("resource is absent after 3 attempts");
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("delete treats an already-absent remote as success through its idempotent resource contract", async () => {
    const step = createStepRunnerDouble();
    const events: OperationLifecycleEvent[] = [];
    const remove = vi.fn(async function* () {});

    const TestResource = resource({
      type: "test/service/delete",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: (async () => ({})) as any,
        delete: async () => undefined,
      });

    const testResource = new TestResource("test-delete");

    await runOperation(
      deleteResourceOperation(step, {
        resource: testResource,
        remove,
        emit: collectLifecycle(events),
      }),
    );

    // State is removed only after the provider delete resolves; which record
    // and version that targets is the driver's concern, not the operation's.
    expect(remove).toHaveBeenCalledOnce();
    expect(events.map((event) => event.status)).toEqual(["start", "success"]);
  });

  it("delete treats ResourceNotFoundError as the resource already being absent", async () => {
    const step = createStepRunnerDouble();
    const events: OperationLifecycleEvent[] = [];
    const remove = vi.fn(async function* () {});

    const TestResource = resource({
      type: "test/service/delete-absent",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: (async () => ({})) as any,
        delete: async () => {
          throw new ResourceNotFoundError("resource is already gone");
        },
      });

    const testResource = new TestResource("test-delete-absent");

    await runOperation(
      deleteResourceOperation(step, {
        resource: testResource,
        remove,
        emit: collectLifecycle(events),
      }),
    );

    // Absence is delete's goal state: state is removed and the operation
    // reports success, which is what makes a crash-window replayed delete
    // idempotent even when the handler surfaces the provider's missing error.
    expect(remove).toHaveBeenCalledOnce();
    expect(events.map((event) => event.status)).toEqual(["start", "success"]);
  });

  it("delete rethrows an unclassified resource error", async () => {
    const step = createStepRunnerDouble();
    const remove = vi.fn(async function* () {});

    const TestResource = resource({
      type: "test/service/delete-miss",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: (async () => ({})) as any,
        delete: async () => {
          const err = new Error("still exists");
          err.name = "DifferentError";
          throw err;
        },
      });

    const testResource = new TestResource("test-delete-miss");

    await expect(
      runOperation(
        deleteResourceOperation(step, {
          resource: testResource,
          remove,
          emit: toEmitStep(),
        }),
      ),
    ).rejects.toMatchObject({
      name: "DifferentError",
      message: "still exists",
    });

    expect(remove).not.toHaveBeenCalled();
  });

  it("emits structured error details on operation failure", async () => {
    const step = createStepRunnerDouble();
    const events: OperationLifecycleEvent[] = [];
    const persist = vi.fn(async function* () {});

    const TestResource = resource({
      type: "test/service/create-error",
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => {
          const err = new Error("boom");
          err.name = "CreateFailed";
          throw err;
        },
        delete: async () => undefined,
      });

    const testResource = new TestResource("test-create-error");

    await expect(
      runOperation(
        createResourceOperation(step, {
          executionId: "test-execution",
          resource: testResource,
          resourceParams: {},
          dependsOn: [],
          persist,
          emit: collectLifecycle(events),
        }),
      ),
    ).rejects.toMatchObject({ name: "CreateFailed", message: "boom" });

    expect(events.map((event) => event.status)).toEqual(["start", "error"]);
    expect(events[1]).toMatchObject({
      operation: "create",
      status: "error",
      resourceId: "test-create-error",
      resourceType: TestResource.type,
      errorName: "CreateFailed",
      errorMessage: "boom",
    });
  });
});
