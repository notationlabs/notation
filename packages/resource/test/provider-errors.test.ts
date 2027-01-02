import { brandError, markError } from "@notation/blueprints-core/internal";
import type { ErrorEntry } from "@notation/blueprints-core";
import { describe, expect, it } from "vitest";
import {
  mapToStandardCreateError,
  mapToStandardError,
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
} from "src";

const clientError = (metadata: object, matched?: ErrorEntry) => {
  const error = Object.assign(new Error("failed"), { metadata, matched });
  markError(error);
  brandError(error, "test/things/create");
  return error;
};

describe("mapToStandardError", () => {
  it("retries a rate limit after the time that the provider gives", () => {
    const limited = clientError({
      status: 403,
      rateLimited: true,
      retryAfterMs: 60_000,
    });
    for (const map of [mapToStandardError, mapToStandardCreateError]) {
      const mapped = map(limited) as ResourceOperationPendingError;
      expect(mapped).toBeInstanceOf(ResourceOperationPendingError);
      expect(mapped.retryAfterMs).toBe(60_000);
      expect(mapped.throttled).toBe(true);
    }
  });

  it("returns an error without a rate limit unchanged", () => {
    const refused = clientError({ status: 403 });
    expect(mapToStandardError(refused)).toBe(refused);
  });
});

describe("mapToStandardCreateError", () => {
  it.each([
    ["no answer", {}],
    ["a server error", { status: 502 }],
    ["an error in an answer with status 200", { status: 200 }],
  ])("doesn't know the outcome after %s", (_, metadata) => {
    expect(mapToStandardCreateError(clientError(metadata))).toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it.each([
    ["a request that wasn't sent", { notSent: true }],
    ["a refused request", { status: 422 }],
  ])("knows that %s made nothing", (_, metadata) => {
    const error = clientError(metadata);
    expect(mapToStandardCreateError(error)).toBe(error);
  });

  it("trusts the blueprint over the status", () => {
    const refused = clientError({ status: 200 }, {
      kind: "invalid",
      callMayHaveApplied: false,
    } as unknown as ErrorEntry);
    expect(mapToStandardCreateError(refused)).toBe(refused);
    expect(
      mapToStandardCreateError(
        clientError({ status: 200 }, { kind: "already exists" }),
      ),
    ).toBeInstanceOf(ResourceAlreadyExistsError);
  });
});
