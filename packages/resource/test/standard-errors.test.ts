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
  const thrown = Object.assign(new Error("throttled"), { matched });
  brandError(thrown, "test/things/create");
  return thrown;
};

const thrownBy = (fn: () => unknown) => {
  try {
    fn();
  } catch (thrown) {
    return thrown;
  }
  throw new Error("returned");
};

describe("standardError", () => {
  it("throws a throttled pending error for a retry error, to try again after 10 seconds", () => {
    const thrown = thrownBy(() =>
      standardError(error, { known: { kind: "retry" } }),
    );

    expect(thrown).toBeInstanceOf(ResourceOperationPendingError);
    expect((thrown as ResourceOperationPendingError).retryAfterMs).toBe(10_000);
    expect((thrown as ResourceOperationPendingError).throttled).toBe(true);
    expect((thrown as Error).message).toBe(error.message);
    expect((thrown as Error).cause).toBe(error);
  });

  it("throws every other error unchanged", () => {
    expect(thrownBy(() => standardError(error))).toBe(error);
    expect(
      thrownBy(() => standardError(error, { known: { kind: "not found" } })),
    ).toBe(error);
    expect(
      thrownBy(() =>
        standardError(error, { known: { kind: "already exists" } }),
      ),
    ).toBe(error);
    expect(thrownBy(() => standardError("refused"))).toBe("refused");
  });

  it("reads the blueprint error from a client's error by default", () => {
    const retry = clientError({ kind: "retry", code: "10001" });
    const thrown = thrownBy(() => standardError(retry));

    expect(thrown).toBeInstanceOf(ResourceOperationPendingError);
    expect((thrown as Error).cause).toBe(retry);
  });

  it("takes a known of undefined as the call's answer, without reading the client's error", () => {
    const retry = clientError({ kind: "retry", code: "10001" });

    expect(thrownBy(() => standardError(retry, { known: undefined }))).toBe(
      retry,
    );
  });
});

describe("standardCreateError", () => {
  it("throws an unknown create for an unknown outcome and an error that the blueprint doesn't list", () => {
    const thrown = thrownBy(() =>
      standardCreateError(error, { outcomeUnknown: true }),
    );

    expect(thrown).toBeInstanceOf(ResourceCreationUnknownError);
    expect((thrown as Error).message).toBe(error.message);
    expect((thrown as Error).cause).toBe(error);
  });

  it("throws an unknown create for an unknown outcome and a retry or an unknown error", () => {
    for (const kind of ["retry", "unknown"] as const) {
      expect(
        thrownBy(() =>
          standardCreateError(error, { outcomeUnknown: true, known: { kind } }),
        ),
      ).toBeInstanceOf(ResourceCreationUnknownError);
    }
  });

  it("takes the blueprint's callMayHaveApplied over the outcome and the kind", () => {
    expect(
      thrownBy(() =>
        standardCreateError(error, {
          outcomeUnknown: false,
          known: { kind: "invalid input", callMayHaveApplied: true },
        }),
      ),
    ).toBeInstanceOf(ResourceCreationUnknownError);
    expect(
      thrownBy(() =>
        standardCreateError(error, {
          outcomeUnknown: true,
          known: { kind: "retry", callMayHaveApplied: false },
        }),
      ),
    ).toBeInstanceOf(ResourceOperationPendingError);
  });

  it("takes over the resource after an already-exists error", () => {
    const thrown = thrownBy(() =>
      standardCreateError(error, {
        outcomeUnknown: true,
        known: { kind: "already exists", code: "10004" },
      }),
    );

    expect(thrown).toBeInstanceOf(ResourceAlreadyExistsError);
    expect((thrown as Error).message).toBe(error.message);
    expect((thrown as Error).cause).toBe(error);
  });

  it("throws what standardError throws when the error tells the outcome", () => {
    expect(
      thrownBy(() =>
        standardCreateError(error, {
          outcomeUnknown: false,
          known: { kind: "retry" },
        }),
      ),
    ).toBeInstanceOf(ResourceOperationPendingError);
    expect(
      thrownBy(() => standardCreateError(error, { outcomeUnknown: false })),
    ).toBe(error);
    expect(
      thrownBy(() =>
        standardCreateError(error, {
          outcomeUnknown: true,
          known: { kind: "invalid input" },
        }),
      ),
    ).toBe(error);
  });

  it("reads the blueprint error from a client's error by default", () => {
    const exists = clientError({ kind: "already exists" });

    expect(
      thrownBy(() => standardCreateError(exists, { outcomeUnknown: true })),
    ).toBeInstanceOf(ResourceAlreadyExistsError);
  });

  it("takes a known of undefined as the call's answer, without reading the client's error", () => {
    const exists = clientError({ kind: "already exists" });

    expect(
      thrownBy(() =>
        standardCreateError(exists, {
          outcomeUnknown: false,
          known: undefined,
        }),
      ),
    ).toBe(exists);
  });
});

describe("createdError", () => {
  it("throws an unknown create with the error's message and the error as its cause", () => {
    const pending = new ResourceOperationPendingError("throttled", {
      retryAfterMs: 1,
    });
    const thrown = thrownBy(() => createdError(pending));

    expect(thrown).toBeInstanceOf(ResourceCreationUnknownError);
    expect((thrown as Error).message).toBe("throttled");
    expect((thrown as Error).cause).toBe(pending);
  });
});
