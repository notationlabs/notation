import * as v from "valibot";
import { resource, ResourceOperationPendingError } from "../helpers/resources";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import {
  RETRY_AFTER_MS,
  PAST_RETRY_MS,
  createRuntime,
} from "../helpers/deployment-runtime";

describe("durable values", () => {
  it("records a date in provider output as a date", async () => {
    const DatedResource = resource<{
      Key: {};
      CreateParams: {};
      UpdateParams: {};
      ReadResult: { CreatedDate: Date };
    }>({ type: "test/durable/dated", deletes: false, provider: "test" })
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
    }>({ type: "test/durable/bytes", deletes: false, provider: "test" })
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
    }>({ type: "test/durable/bytes", deletes: false, provider: "test" })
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
      deletes: false,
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
