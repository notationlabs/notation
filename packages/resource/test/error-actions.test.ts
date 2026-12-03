import { describe, expect, it } from "vitest";
import {
  applyErrorAction,
  createMayHaveApplied,
  errorAction,
  ResourceAlreadyExistsError,
  ResourceOperationPendingError,
  type ErrorAction,
} from "src";

describe("errorAction", () => {
  const notFound = { kind: "not found", code: "10006" };

  it("takes the action of the error's code over the action of its kind", () => {
    const actions = {
      "not found": { value: undefined },
      "10006": { message: "Gone" },
    };

    expect(errorAction(notFound, actions, "other")).toEqual({
      message: "Gone",
    });
  });

  it("takes the action of the error's kind", () => {
    expect(
      errorAction(notFound, { "not found": { value: undefined } }, "other"),
    ).toEqual({ value: undefined });
  });

  it("fails an error without an action", () => {
    expect(errorAction(notFound, {}, "other")).toBe("fail");
    expect(errorAction({ kind: "invalid input" }, {}, "create")).toBe("fail");
  });

  it("tries a retry error again after 10 seconds", () => {
    expect(errorAction({ kind: "retry" }, {}, "other")).toEqual({
      retryAfterSeconds: 10,
    });
  });

  it("takes over the resource after an already-exists error of a create only", () => {
    const exists = { kind: "already exists", code: "10004" };

    expect(errorAction(exists, {}, "create")).toBe("alreadyExists");
    expect(errorAction(exists, {}, "other")).toBe("fail");
  });
});

describe("applyErrorAction", () => {
  const error = new Error("refused");
  const apply = (action: ErrorAction) => {
    try {
      return { value: applyErrorAction(action, error) };
    } catch (thrown) {
      return { thrown };
    }
  };

  it("returns the value of a value action", () => {
    expect(apply({ value: 1 })).toEqual({ value: 1 });
  });

  it("throws the error for a fail action", () => {
    expect(apply("fail").thrown).toBe(error);
  });

  it("throws an already-exists error for an alreadyExists action", () => {
    const { thrown } = apply("alreadyExists");

    expect(thrown).toBeInstanceOf(ResourceAlreadyExistsError);
    expect((thrown as Error).cause).toBe(error);
  });

  it("throws an error with the action's message", () => {
    const { thrown } = apply({ message: "Explained" });

    expect(String(thrown)).toBe("Error: Explained");
    expect((thrown as Error).cause).toBe(error);
  });

  it("throws a throttled pending error with the delay for a retry action", () => {
    const { thrown } = apply({ retryAfterSeconds: 60 });

    expect(thrown).toBeInstanceOf(ResourceOperationPendingError);
    expect((thrown as ResourceOperationPendingError).retryAfterMs).toBe(60_000);
    expect((thrown as ResourceOperationPendingError).throttled).toBe(true);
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
