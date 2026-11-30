import { describe, expect, it } from "vitest";
import { CloudflareApiError } from "src/api/client";
import { matchError, type OperationError } from "src/api/operation";
import { createBucket } from "src/resources/r2/generated/r2-bucket.api";

const apiError = (
  status: number,
  errors: { code?: number; message: string }[],
) => new CloudflareApiError("GET /x", status, errors);

const tagOf = (errors: readonly OperationError[], error: CloudflareApiError) =>
  matchError(errors, error)?.tag;

describe("matchError", () => {
  const create = createBucket.errors;

  it("matches a bucket that exists by its code and status", () => {
    expect(
      tagOf(create, apiError(409, [{ code: 10004, message: "exists" }])),
    ).toBe("10004 already exists");
  });

  it("matches an error without a code by its status and message", () => {
    expect(
      tagOf(
        create,
        apiError(400, [{ message: "BadRequest: invalid jurisdiction" }]),
      ),
    ).toBe("status 400 invalid input");
  });

  it("matches nothing for a 400 without a known code or message", () => {
    expect(
      tagOf(create, apiError(400, [{ code: 1, message: "other" }])),
    ).toBeUndefined();
  });

  it("matches a matcher on the status against a response without errors", () => {
    const errors = [
      { tag: "Gone", matchers: [{ status: 410 }], action: "fail" },
    ] as const;
    expect(tagOf(errors, apiError(410, []))).toBe("Gone");
  });

  it("picks the matcher with the most constraints, and the first on a tie", () => {
    const errors = [
      { tag: "ByStatus", matchers: [{ status: 400 }], action: "fail" },
      {
        tag: "ByStatusAndCode",
        matchers: [{ status: 400, code: 7 }],
        action: "fail",
      },
      { tag: "ByCode", matchers: [{ code: 7 }], action: "fail" },
    ] as const;
    expect(tagOf(errors, apiError(400, [{ code: 7, message: "x" }]))).toBe(
      "ByStatusAndCode",
    );
    expect(tagOf(errors, apiError(400, [{ code: 8, message: "x" }]))).toBe(
      "ByStatus",
    );
    expect(
      tagOf(
        errors.slice(0, 1).concat(errors[2]),
        apiError(400, [{ code: 7, message: "x" }]),
      ),
    ).toBe("ByStatus");
  });

  it("matches nothing with a message matcher that has no constraint", () => {
    const errors = [
      { tag: "Empty", matchers: [{ message: {} }], action: "fail" },
    ] as const;
    expect(
      tagOf(errors, apiError(400, [{ message: "anything" }])),
    ).toBeUndefined();
  });
});
