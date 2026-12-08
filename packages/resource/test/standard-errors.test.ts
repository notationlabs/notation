import type { ErrorEntry } from "@notation/blueprints-core";
import { brandError } from "@notation/blueprints-core/internal";
import { describe, expect, it } from "vitest";
import {
  createdError,
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
  standardCreateError,
  standardError,
} from "src";

const error = new Error("POST /things failed: refused");

// An error as a Blueprints client throws it for a call's blueprint error.
const clientError = (matched: ErrorEntry) => {
  const mapped = Object.assign(new Error("throttled"), { matched });
  brandError(mapped, "test/things/create");
  return mapped;
};

describe("standardError", () => {
  it("returns a throttled pending error for a retry error, to try again after 10 seconds", () => {
    const mapped = standardError(error, { known: { kind: "retry" } });

    expect(mapped).toBeInstanceOf(ResourceOperationPendingError);
    expect((mapped as ResourceOperationPendingError).retryAfterMs).toBe(10_000);
    expect((mapped as ResourceOperationPendingError).throttled).toBe(true);
    expect((mapped as Error).message).toBe(error.message);
    expect((mapped as Error).cause).toBe(error);
  });

  it("returns every other error unchanged", () => {
    expect(standardError(error)).toBe(error);
    expect(standardError(error, { known: { kind: "not found" } })).toBe(error);
    expect(standardError(error, { known: { kind: "already exists" } })).toBe(
      error,
    );
    expect(standardError("refused")).toBe("refused");
  });

  it("reads the blueprint error from a client's error by default", () => {
    const retry = clientError({ kind: "retry", code: "10001" });
    const mapped = standardError(retry);

    expect(mapped).toBeInstanceOf(ResourceOperationPendingError);
    expect((mapped as Error).cause).toBe(retry);
  });

  it("takes a known of undefined as the call's answer, without reading the client's error", () => {
    const retry = clientError({ kind: "retry", code: "10001" });

    expect(standardError(retry, { known: undefined })).toBe(retry);
  });
});

describe("standardCreateError", () => {
  it("returns an unknown create for an unknown outcome and an error that the blueprint doesn't list", () => {
    const mapped = standardCreateError(error, { outcomeUnknown: true });

    expect(mapped).toBeInstanceOf(ResourceCreationUnknownError);
    expect((mapped as Error).message).toBe(error.message);
    expect((mapped as Error).cause).toBe(error);
  });

  it("returns an unknown create for an unknown outcome and a retry or an unknown error", () => {
    for (const kind of ["retry", "unknown"] as const) {
      expect(
        standardCreateError(error, { outcomeUnknown: true, known: { kind } }),
      ).toBeInstanceOf(ResourceCreationUnknownError);
    }
  });

  it("takes the blueprint's callMayHaveApplied over the outcome and the kind", () => {
    expect(
      standardCreateError(error, {
        outcomeUnknown: false,
        known: { kind: "invalid input", callMayHaveApplied: true },
      }),
    ).toBeInstanceOf(ResourceCreationUnknownError);
    expect(
      standardCreateError(error, {
        outcomeUnknown: true,
        known: { kind: "retry", callMayHaveApplied: false },
      }),
    ).toBeInstanceOf(ResourceOperationPendingError);
  });

  it("takes over the resource after an already-exists error", () => {
    const mapped = standardCreateError(error, {
      outcomeUnknown: true,
      known: { kind: "already exists", code: "10004" },
    });

    expect(mapped).toBeInstanceOf(ResourceAlreadyExistsError);
    expect((mapped as Error).message).toBe(error.message);
    expect((mapped as Error).cause).toBe(error);
  });

  it("returns what standardError returns when the error tells the outcome", () => {
    expect(
      standardCreateError(error, {
        outcomeUnknown: false,
        known: { kind: "retry" },
      }),
    ).toBeInstanceOf(ResourceOperationPendingError);
    expect(standardCreateError(error, { outcomeUnknown: false })).toBe(error);
    expect(
      standardCreateError(error, {
        outcomeUnknown: true,
        known: { kind: "invalid input" },
      }),
    ).toBe(error);
  });

  it("reads the blueprint error from a client's error by default", () => {
    const exists = clientError({ kind: "already exists" });

    expect(
      standardCreateError(exists, { outcomeUnknown: true }),
    ).toBeInstanceOf(ResourceAlreadyExistsError);
  });

  it("takes a known of undefined as the call's answer, without reading the client's error", () => {
    const exists = clientError({ kind: "already exists" });

    expect(
      standardCreateError(exists, {
        outcomeUnknown: false,
        known: undefined,
      }),
    ).toBe(exists);
  });
});

describe("createdError", () => {
  it("returns an unknown create with the error's message and the error as its cause", () => {
    const pending = new ResourceOperationPendingError("throttled", {
      retryAfterMs: 1,
    });
    const mapped = createdError(pending);

    expect(mapped).toBeInstanceOf(ResourceCreationUnknownError);
    expect((mapped as Error).message).toBe("throttled");
    expect((mapped as Error).cause).toBe(pending);
  });
});
