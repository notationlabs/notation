import { describe, expect, it } from "vitest";
import {
  findOperationError,
  handleOperationError,
  matchesText,
  ResourceAlreadyExistsError,
  ResourceOperationPendingError,
  type OperationError,
} from "src";

type Matcher = { code?: number; status?: number };

const byStatus = {
  tag: "ByStatus",
  matchers: [{ status: 400 }],
  action: "fail",
} as const;
const byStatusAndCode = {
  tag: "ByStatusAndCode",
  matchers: [{ status: 400, code: 7 }],
  action: "fail",
} as const;
const byCode = {
  tag: "ByCode",
  matchers: [{ code: 7 }],
  action: "fail",
} as const;

const find = (
  errors: readonly OperationError<Matcher>[],
  status: number,
  code: number,
) =>
  findOperationError(
    errors,
    (matcher) =>
      (matcher.code === undefined || matcher.code === code) &&
      (matcher.status === undefined || matcher.status === status),
  )?.tag;

describe("findOperationError", () => {
  it("picks the matcher with the most constraints", () => {
    const errors = [byStatus, byStatusAndCode, byCode] as const;

    expect(find(errors, 400, 7)).toBe("ByStatusAndCode");
    expect(find(errors, 400, 8)).toBe("ByStatus");
  });

  it("picks the error listed first on a tie", () => {
    expect(find([byStatus, byCode], 400, 7)).toBe("ByStatus");
    expect(find([byCode, byStatus], 400, 7)).toBe("ByCode");
  });

  it("matches nothing with a matcher that has no constraints", () => {
    const errors = [{ tag: "Empty", matchers: [{}], action: "fail" }] as const;

    expect(find(errors, 400, 7)).toBeUndefined();
  });

  it("doesn't count a member that is set to undefined as a constraint", () => {
    const errors = [
      { tag: "Undefined", matchers: [{ code: undefined }], action: "fail" },
    ] as const;

    expect(find(errors, 400, 7)).toBeUndefined();
  });
});

describe("matchesText", () => {
  it("matches exact text, a substring and a regex", () => {
    expect(matchesText("a b", "a b")).toBe(true);
    expect(matchesText("a", "a b")).toBe(false);
    expect(matchesText({ includes: "b" }, "a b")).toBe(true);
    expect(matchesText({ matches: "^a .$" }, "a b")).toBe(true);
    expect(matchesText({ matches: "^b" }, "a b")).toBe(false);
  });

  it("matches nothing with a matcher that has no constraint", () => {
    expect(matchesText({}, "anything")).toBe(false);
  });
});

describe("handleOperationError", () => {
  const error = new Error("refused");
  const handle = (
    action: OperationError<Matcher>["action"],
    serverError = false,
    notApplied?: true,
  ) => {
    try {
      return {
        value: handleOperationError(
          { tag: "x", matchers: [], action, notApplied },
          error,
          serverError,
        ),
      };
    } catch (thrown) {
      return { thrown };
    }
  };

  it("throws the error when no error matches", () => {
    expect(() => handleOperationError(undefined, error, false)).toThrow(error);
  });

  it("returns the value of a value action", () => {
    expect(handle({ value: undefined })).toEqual({ value: undefined });
  });

  it("throws the error for a fail action", () => {
    expect(handle("fail").thrown).toBe(error);
  });

  it("throws an already-exists error for an alreadyExists action", () => {
    const { thrown } = handle("alreadyExists");

    expect(thrown).toBeInstanceOf(ResourceAlreadyExistsError);
    expect((thrown as Error).cause).toBe(error);
  });

  it("throws an error with the action's message", () => {
    const { thrown } = handle({ message: "Explained" });

    expect(String(thrown)).toBe("Error: Explained");
    expect((thrown as Error).cause).toBe(error);
  });

  it("throws a pending error with the delay for a retry action", () => {
    const { thrown } = handle({ retryAfterSeconds: 60 });

    expect(thrown).toBeInstanceOf(ResourceOperationPendingError);
    expect((thrown as ResourceOperationPendingError).retryAfterMs).toBe(60_000);
  });

  it("throws a server error unchanged, since it may have taken effect", () => {
    expect(handle({ value: undefined }, true).thrown).toBe(error);
  });

  it("applies the action to a server error that can't have taken effect", () => {
    expect(handle({ value: 1 }, true, true)).toEqual({ value: 1 });
  });

  it("fails a server error that can't have taken effect with a new error", () => {
    const { thrown } = handle("fail", true, true);

    expect(thrown).not.toBe(error);
    expect((thrown as Error).message).toBe("refused");
    expect((thrown as Error).cause).toBe(error);
  });
});
