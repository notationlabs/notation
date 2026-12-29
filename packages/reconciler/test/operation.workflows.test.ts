import * as v from "valibot";
import { describe, expect, it, vi } from "vitest";
import {
  resource,
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceType,
} from "./helpers/resources";
import type { StateNode } from "@notation/state";
import {
  createResourceOperation,
  deleteResourceOperation,
  readResourceOperation,
  updateResourceOperation,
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

/**
 * Defines a resource whose key, `name`, is a param, and whose create the
 * provider refuses with a plain error when the resource exists, as
 * WorkerScript and R2Bucket do. `remote` maps the name of each resource that
 * exists to the resource.
 */
function defineNamed(
  type: ResourceType,
  options: { readable?: boolean; computedKey?: boolean } = {},
) {
  const remote = new Map<string, { name: string; size: string }>();
  const create = vi.fn(async (params: any) => {
    if (remote.has(params.name)) {
      throw new Error(`${params.name} is taken`);
    }
    remote.set(params.name, { name: params.name, size: params.size });
    return options.computedKey ? { remoteId: `id-${params.name}` } : {};
  });
  const read = vi.fn(async (key: any) => {
    const found = remote.get(key.name);
    if (!found) throw new ResourceNotFoundError(`${key.name} is absent`);
    return found;
  });
  const Named = resource({ type, deletes: false, provider: "test" })
    .defineSchema({
      name: {
        presence: "required",
        propertyType: "param",
        primaryKey: true,
        value: v.string(),
      },
      size: {
        presence: "required",
        propertyType: "param",
        value: v.string(),
      },
      ...(options.computedKey
        ? {
            remoteId: {
              presence: "required",
              propertyType: "computed",
              primaryKey: true,
              value: v.string(),
            },
          }
        : {}),
    } as any)
    .defineOperations({
      create: create as any,
      ...(options.readable === false ? {} : { read: read as any }),
      update: async () => undefined,
      delete: async () => undefined,
    });
  return { Named, remote, create, read };
}

/** Returns the "creating" record that an earlier create of `name` left. */
function creatingRecord(id: string, type: string, name: string): StateNode {
  return {
    version: 1,
    id,
    type,
    provider: "test",
    config: { name, size: "small" },
    params: { name, size: "small" },
    output: { name },
    lastOperation: "creating",
    lastOperationAt: new Date().toISOString(),
  };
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
    }>({ type: "test/service/create", deletes: false, provider: "test" })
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
    expect(persist).toHaveBeenCalledTimes(3);
    expect(persist).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        lastOperation: "creating",
        params: {},
        output: {},
      }),
      "creating",
    );
    expect(persist).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ lastOperation: "create", needsRead: true }),
      "created",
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
    }>({ type: "test/service/read", deletes: false, provider: "test" })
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
      deletes: false,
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
    const read = vi.fn(async () => {
      throw new ResourceNotFoundError("resource is absent");
    });
    const TestResource = resource({
      type: "test/service/eventually-visible",
      deletes: false,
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
    expect(read).toHaveBeenCalledOnce();
    expect(persist).toHaveBeenCalledTimes(3);
    expect(persist).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ lastOperation: "creating" }),
      "creating",
    );
    expect(persist).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ lastOperation: "create", needsRead: true }),
      "created",
    );
    expect(persist).toHaveBeenLastCalledWith(
      expect.objectContaining({ lastOperation: "create", needsRead: true }),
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
      deletes: false,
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
      deletes: false,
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

  describe("a create that starts from a creating record", () => {
    const params = { name: "app", size: "large" };

    it("takes over the resource that the earlier create made, without creating it again", async () => {
      const type = "test/service/creating-exists" as ResourceType;
      const { Named, remote, create, read } = defineNamed(type);
      remote.set("app", { name: "app", size: "small" });
      const persist = vi.fn(async function* () {});
      const named = new Named("named", { config: params as any });

      const result = await runOperation(
        createResourceOperation(createStepRunnerDouble(), {
          executionId: "test-execution",
          resource: named,
          resourceParams: params,
          dependsOn: [],
          persist,
          emit: toEmitStep(),
          prior: creatingRecord("named", type, "app"),
        }),
      );

      expect(result).toEqual({ tookOver: true });
      expect(create).not.toHaveBeenCalled();
      // The read before the create, and the read of the takeover.
      expect(read).toHaveBeenCalledTimes(2);
      expect(persist).toHaveBeenCalledOnce();
      // The params the read returned, so that the caller updates `size`.
      expect(persist).toHaveBeenCalledWith(
        expect.objectContaining({
          lastOperation: "create",
          params: { name: "app", size: "small" },
        }),
        "taken-over",
      );
    });

    it("creates the resource when the earlier create made none", async () => {
      const type = "test/service/creating-absent" as ResourceType;
      const { Named, remote, create, read } = defineNamed(type);
      const persist = vi.fn(async function* () {});
      const named = new Named("named", { config: params as any });

      const result = await runOperation(
        createResourceOperation(createStepRunnerDouble(), {
          executionId: "test-execution",
          resource: named,
          resourceParams: params,
          dependsOn: [],
          persist,
          emit: toEmitStep(),
          prior: creatingRecord("named", type, "app"),
        }),
      );

      expect(result).toEqual({ tookOver: false });
      expect(create).toHaveBeenCalledOnce();
      expect([...remote.keys()]).toEqual(["app"]);
      // The read before the create, and the read after it.
      expect(read).toHaveBeenCalledTimes(2);
      expect(persist).toHaveBeenLastCalledWith(
        expect.objectContaining({ lastOperation: "create", params }),
      );
    });

    it("creates without reading first when no earlier create left a creating record", async () => {
      const type = "test/service/creating-none" as ResourceType;
      const { Named, remote, create } = defineNamed(type);
      remote.set("app", { name: "app", size: "small" });
      const persist = vi.fn(async function* () {});

      await expect(
        runOperation(
          createResourceOperation(createStepRunnerDouble(), {
            executionId: "test-execution",
            resource: new Named("named", { config: params as any }),
            resourceParams: params,
            dependsOn: [],
            persist,
            emit: toEmitStep(),
          }),
        ),
      ).rejects.toThrow("app is taken");
      expect(create).toHaveBeenCalledOnce();
      expect(persist).toHaveBeenLastCalledWith(null, "restored");
    });

    it("does not read first when the provider assigns part of the key", async () => {
      const type = "test/service/creating-computed" as ResourceType;
      const { Named, remote, create, read } = defineNamed(type, {
        computedKey: true,
      });
      remote.set("app", { name: "app", size: "small" });
      const persist = vi.fn(async function* () {});
      const prior = creatingRecord("named", type, "app");

      await expect(
        runOperation(
          createResourceOperation(createStepRunnerDouble(), {
            executionId: "test-execution",
            resource: new Named("named", { config: params as any }),
            resourceParams: params,
            dependsOn: [],
            persist,
            emit: toEmitStep(),
            prior,
          }),
        ),
      ).rejects.toThrow("app is taken");
      expect(read).not.toHaveBeenCalled();
      expect(create).toHaveBeenCalledOnce();
      // The record that the create started from is written back.
      expect(persist).toHaveBeenLastCalledWith(
        expect.objectContaining({ lastOperation: "creating" }),
        "restored",
      );
    });

    it("refuses an existing resource that has the key of the resource it replaces", async () => {
      const type = "test/service/creating-replaced" as ResourceType;
      const { Named, remote, create } = defineNamed(type);
      remote.set("app", { name: "app", size: "small" });
      const persist = vi.fn(async function* () {});
      const replaces: StateNode = {
        ...creatingRecord("named", type, "app"),
        lastOperation: "create",
        output: { name: "app", size: "small" },
      };

      await expect(
        runOperation(
          createResourceOperation(createStepRunnerDouble(), {
            executionId: "test-execution",
            resource: new Named("named", { config: params as any }),
            resourceParams: params,
            dependsOn: [],
            persist,
            emit: toEmitStep(),
            prior: creatingRecord("named", type, "app"),
            replaces,
          }),
        ),
      ).rejects.toThrow(ResourceAlreadyExistsError);
      expect(create).not.toHaveBeenCalled();
      expect(persist).toHaveBeenCalledOnce();
      expect(persist).toHaveBeenCalledWith(
        expect.objectContaining({ lastOperation: "create" }),
        "restored",
      );
    });

    it("keeps the creating record when a create that applied is still pending after its last attempt, and the next deploy records the resource", async () => {
      const type = "test/service/creating-applied-pending" as ResourceType;
      const { Named, remote, create, read } = defineNamed(type);
      // The provider makes the resource, then waits for it, as R2CustomDomain
      // waits for its certificate.
      create.mockImplementation(async (params: any, context?: any) => {
        if (!context) remote.set(params.name, { ...params });
        throw new ResourceOperationPendingError("certificate is pending", {
          retryAfterMs: 10,
          callbackContext: { attachedAt: 1 },
        });
      });
      const records: unknown[] = [];
      const persist = vi.fn(async function* (record: unknown) {
        records.push(record);
      });

      const failure = runOperation(
        createResourceOperation(createStepRunnerDouble(), {
          executionId: "deploy-1",
          resource: new Named("named", { config: params as any }),
          resourceParams: params,
          dependsOn: [],
          persist,
          emit: toEmitStep(),
          maxOperationAttempts: 2,
        }),
      );

      await expect(failure).rejects.toThrow(ResourceCreationUnknownError);
      await expect(failure).rejects.toThrow(
        "The create of named remained pending after 2 attempts, so the " +
          "resource may exist. The next deploy checks for it, and records it " +
          "if it exists. The last attempt ended with: certificate is pending",
      );
      expect(create).toHaveBeenCalledTimes(2);
      expect(persist).toHaveBeenCalledOnce();
      expect(persist).toHaveBeenCalledWith(
        expect.objectContaining({ lastOperation: "creating" }),
        "creating",
      );

      // The next deploy starts from the creating record.
      const prior = { version: 1, ...(records[0] as object) } as StateNode;
      const next = vi.fn(async function* () {});
      const result = await runOperation(
        createResourceOperation(createStepRunnerDouble(), {
          executionId: "deploy-2",
          resource: new Named("named", { config: params as any }),
          resourceParams: params,
          dependsOn: [],
          persist: next,
          emit: toEmitStep(),
          prior,
        }),
      );

      expect(result).toEqual({ tookOver: true });
      expect(create).toHaveBeenCalledTimes(2);
      // The read before the create, and the read of the takeover.
      expect(read).toHaveBeenCalledTimes(2);
      expect(next).toHaveBeenCalledOnce();
      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({ lastOperation: "create", params }),
        "taken-over",
      );
    });

    it("writes back the record the create started from when a create that made nothing is still pending after its last attempt", async () => {
      const type = "test/service/creating-refused-pending" as ResourceType;
      const { Named, create } = defineNamed(type);
      // A refusal that can succeed later, such as a rate limit, carries no
      // callback context.
      create.mockImplementation(async () => {
        throw new ResourceOperationPendingError("rate limited", {
          retryAfterMs: 10,
          throttled: true,
        });
      });
      const persist = vi.fn(async function* () {});

      await expect(
        runOperation(
          createResourceOperation(createStepRunnerDouble(), {
            executionId: "deploy-1",
            resource: new Named("named", { config: params as any }),
            resourceParams: params,
            dependsOn: [],
            persist,
            emit: toEmitStep(),
            maxOperationAttempts: 2,
          }),
        ),
      ).rejects.toThrow("rate limited after 2 attempts");
      expect(create).toHaveBeenCalledTimes(2);
      expect(persist).toHaveBeenLastCalledWith(null, "restored");
    });

    it("does not read first, and refuses the takeover, for a class with no read", async () => {
      const type = "test/service/creating-unreadable" as ResourceType;
      const { Named, remote, create } = defineNamed(type, { readable: false });
      remote.set("app", { name: "app", size: "small" });
      create.mockImplementationOnce(async () => {
        throw new ResourceAlreadyExistsError("app exists");
      });
      const persist = vi.fn(async function* () {});

      await expect(
        runOperation(
          createResourceOperation(createStepRunnerDouble(), {
            executionId: "test-execution",
            resource: new Named("named", { config: params as any }),
            resourceParams: params,
            dependsOn: [],
            persist,
            emit: toEmitStep(),
            prior: creatingRecord("named", type, "app"),
          }),
        ),
      ).rejects.toThrow("Cannot take over named");
      expect(create).toHaveBeenCalledOnce();
      expect(persist).toHaveBeenLastCalledWith(
        expect.objectContaining({ lastOperation: "creating" }),
        "restored",
      );
    });
  });

  describe("an update of a resource with immutable outputs", () => {
    /**
     * Defines a resource whose computed key `id` and computed `arn` only a
     * replace changes, and whose `etag` changes on every update. `remote`
     * is what read returns.
     */
    function defineVersioned(remote: {
      id: string;
      arn: string;
      etag: string;
    }) {
      return resource<{
        Key: { id: string };
        CreateParams: { size: string };
        UpdateParams: { size: string };
        ReadResult: { id: string; arn: string; etag: string };
      }>({ type: "test/service/versioned", deletes: false, provider: "test" })
        .defineSchema({
          id: {
            propertyType: "computed",
            presence: "required",
            primaryKey: true,
            value: v.string(),
          },
          size: {
            propertyType: "param",
            presence: "required",
            value: v.string(),
          },
          arn: {
            propertyType: "computed",
            presence: "required",
            immutable: true,
            value: v.string(),
          },
          etag: {
            propertyType: "computed",
            presence: "required",
            value: v.string(),
          },
        })
        .defineOperations({
          create: async () => ({ id: remote.id }),
          read: async () => ({ ...remote }),
          update: async () => undefined,
          delete: async () => undefined,
        });
    }

    const recorded = { id: "1", size: "small", arn: "arn:1", etag: "e1" };

    async function update(remote: { id: string; arn: string; etag: string }) {
      const Versioned = defineVersioned(remote);
      const instance = new Versioned("versioned", { config: { size: "big" } });
      instance.setOutput(recorded);
      const persist = vi.fn(async function* () {});
      const run = runOperation(
        updateResourceOperation(createStepRunnerDouble(), {
          resource: instance,
          resourceParams: await instance.getParams(),
          persistedOutput: recorded,
          patch: { size: "big" },
          recordedParams: { size: "small" },
          dependsOn: [],
          persist,
          emit: collectLifecycle([]),
        }),
      );
      return { run, persist };
    }

    it("succeeds when only an output that is not immutable changed", async () => {
      const { run, persist } = await update({
        id: "1",
        arn: "arn:1",
        etag: "e2",
      });
      await run;
      expect(persist).toHaveBeenCalledWith(
        expect.objectContaining({
          output: { id: "1", size: "big", arn: "arn:1", etag: "e2" },
        }),
      );
    });

    it("records the outputs that the update returned, and then fails naming each immutable output that changed", async () => {
      const { run, persist } = await update({
        id: "2",
        arn: "arn:2",
        etag: "e2",
      });
      await expect(run).rejects.toThrow(
        /^versioned \(test\/service\/versioned\).*: these outputs changed, though the schema says that only a replace changes them: arn, id\. An update changed them/,
      );
      expect(persist).toHaveBeenCalledWith(
        expect.objectContaining({
          lastOperation: "update",
          output: { id: "2", size: "big", arn: "arn:2", etag: "e2" },
        }),
      );
    });
  });

  it("delete treats an already-absent remote as success through its idempotent resource contract", async () => {
    const step = createStepRunnerDouble();
    const events: OperationLifecycleEvent[] = [];
    const remove = vi.fn(async function* () {});

    const TestResource = resource({
      type: "test/service/delete",
      deletes: false,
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
        recordedParams: {},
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
      deletes: false,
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
        recordedParams: {},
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
      deletes: false,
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
          recordedParams: {},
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
      deletes: false,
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
