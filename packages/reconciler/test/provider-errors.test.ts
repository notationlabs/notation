import { resource } from "./helpers/resources";
import { describe, expect, it } from "vitest";
import { markError } from "@notation/blueprints-core/internal";
import type { ReconcilerEvent } from "../src/events";
import { createRuntime } from "./helpers/deployment-runtime";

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
    const Bucket = resource({
      type: "test/durable/bucket",
      deletes: false,
      provider: "test",
    })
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
