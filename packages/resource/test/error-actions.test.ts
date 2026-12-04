import { describe, expect, it } from "vitest";
import {
  actOnError,
  afterCreate,
  createMayHaveApplied,
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
} from "src";

describe("actOnError", () => {
  const error = new Error("refused");
  const notFound = { kind: "not found", code: "10006" } as const;
  const thrownBy = (act: () => unknown) => {
    try {
      act();
    } catch (thrown) {
      return thrown;
    }
    throw new Error("actOnError returned");
  };

  it("takes the action of the error's code over the action of its kind", () => {
    const thrown = thrownBy(() =>
      actOnError(
        notFound,
        error,
        { "not found": "return undefined", "10006": { message: "Gone" } },
        { create: false },
      ),
    );

    expect(String(thrown)).toBe("Error: Gone");
    expect((thrown as Error).cause).toBe(error);
  });

  it("returns undefined for a return undefined action of the error's kind", () => {
    expect(
      actOnError(
        notFound,
        error,
        { "not found": "return undefined" },
        { create: false },
      ),
    ).toBeUndefined();
  });

  it("throws the error unchanged without an action", () => {
    expect(
      thrownBy(() => actOnError(notFound, error, undefined, { create: false })),
    ).toBe(error);
    expect(
      thrownBy(() =>
        actOnError({ kind: "invalid input" }, error, {}, { create: true }),
      ),
    ).toBe(error);
  });

  it("throws a throttled pending error for a retry error, to try again after 10 seconds", () => {
    const thrown = thrownBy(() =>
      actOnError({ kind: "retry" }, error, undefined, { create: false }),
    );

    expect(thrown).toBeInstanceOf(ResourceOperationPendingError);
    expect((thrown as ResourceOperationPendingError).retryAfterMs).toBe(10_000);
    expect((thrown as ResourceOperationPendingError).throttled).toBe(true);
  });

  it("takes over the resource after an already-exists error of a create only", () => {
    const exists = { kind: "already exists", code: "10004" } as const;

    const thrown = thrownBy(() =>
      actOnError(exists, error, undefined, { create: true }),
    );
    expect(thrown).toBeInstanceOf(ResourceAlreadyExistsError);
    expect((thrown as Error).cause).toBe(error);
    expect(
      thrownBy(() => actOnError(exists, error, undefined, { create: false })),
    ).toBe(error);
  });

  it("gives a pending error and a takeover the message of the options", () => {
    const retry = thrownBy(() =>
      actOnError({ kind: "retry" }, error, undefined, {
        create: false,
        message: "POST /things failed: refused",
      }),
    );
    const exists = thrownBy(() =>
      actOnError({ kind: "already exists" }, error, undefined, {
        create: true,
        message: "POST /things failed: refused",
      }),
    );

    expect((retry as Error).message).toBe("POST /things failed: refused");
    expect((retry as Error).cause).toBe(error);
    expect((exists as Error).message).toBe("POST /things failed: refused");
  });

  it("finds no action for a code that is the name of a member of Object.prototype", () => {
    for (const code of ["toString", "constructor", "hasOwnProperty"]) {
      expect(
        thrownBy(() =>
          actOnError(
            { kind: "invalid input", code },
            error,
            {},
            {
              create: false,
            },
          ),
        ),
      ).toBe(error);
    }
  });
});

describe("createMayHaveApplied", () => {
  it("is true for an unknown outcome and an error that the blueprint doesn't list", () => {
    expect(createMayHaveApplied(undefined, true)).toBe(true);
  });

  it("is true for an unknown outcome and a retry or an unknown error", () => {
    expect(createMayHaveApplied({ kind: "retry" }, true)).toBe(true);
    expect(createMayHaveApplied({ kind: "unknown" }, true)).toBe(true);
  });

  it("is false for an error that says the provider refused the call", () => {
    expect(createMayHaveApplied({ kind: "invalid input" }, true)).toBe(false);
    expect(createMayHaveApplied({ kind: "already exists" }, true)).toBe(false);
  });

  it("is false when the error tells the outcome and the blueprint doesn't say", () => {
    expect(createMayHaveApplied(undefined, false)).toBe(false);
    expect(createMayHaveApplied({ kind: "retry" }, false)).toBe(false);
  });

  it("takes the blueprint's callMayHaveApplied over the outcome and the kind", () => {
    expect(
      createMayHaveApplied({ kind: "retry", callMayHaveApplied: false }, true),
    ).toBe(false);
    expect(
      createMayHaveApplied(
        { kind: "invalid input", callMayHaveApplied: true },
        false,
      ),
    ).toBe(true);
  });
});

describe("afterCreate", () => {
  it("returns what the calls return", async () => {
    expect(await afterCreate(async () => 1)).toBe(1);
  });

  it("makes an error of the calls, also a pending error, an unknown create", async () => {
    const pending = new ResourceOperationPendingError("throttled", {
      retryAfterMs: 1,
    });
    const thrown = await afterCreate(() => Promise.reject(pending)).catch(
      (error: unknown) => error,
    );

    expect(thrown).toBeInstanceOf(ResourceCreationUnknownError);
    expect((thrown as Error).message).toBe(
      "The resource was created, but a call after the create failed: throttled",
    );
    expect((thrown as Error).cause).toBe(pending);
  });

  it("throws an unknown create of the calls unchanged", async () => {
    const unknown = new ResourceCreationUnknownError("unknown");
    const thrown = await afterCreate(() => Promise.reject(unknown)).catch(
      (error: unknown) => error,
    );

    expect(thrown).toBe(unknown);
  });
});
