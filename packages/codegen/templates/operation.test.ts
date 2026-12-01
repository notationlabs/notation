import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { CloudflareApiError } from "src/api/client";
import {
  matchError,
  send,
  sendCreate,
  withoutNulls,
  type Operation,
  type OperationError,
} from "src/api/operation";

const apiError = (
  status: number,
  errors: { code?: number; message: string }[],
) => new CloudflareApiError("GET /x", status, errors);

const tagOf = (errors: readonly OperationError[], error: CloudflareApiError) =>
  matchError(errors, error)?.tag;

describe("matchError", () => {
  const create = [
    {
      tag: "10004 already exists",
      matchers: [{ code: 10004, status: 409 }],
      action: "fail",
    },
    {
      tag: "status 400 invalid input",
      matchers: [{ status: 400, message: { matches: "^BadRequest: .*$" } }],
      action: "fail",
    },
  ] as const;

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

const fail = (status: number, code: number) =>
  Response.json(
    { success: false, errors: [{ code, message: "failed" }], result: null },
    { status },
  );

const operation = (errors: readonly OperationError[]) =>
  ({
    name: "CreateThing",
    method: "POST",
    path: (_input: {}) => "/accounts/acc/things",
    errors,
  }) as const satisfies Operation;

describe("send", () => {
  beforeEach(() => {
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("throws a pending error with the delay for a retry action", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(fail(409, 10073));
    const retry = operation([
      {
        tag: "10073 retry",
        matchers: [{ code: 10073, status: 409 }],
        action: { retryAfterSeconds: 60 },
      },
    ]);

    const error = await send(retry, {}).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect((error as ResourceOperationPendingError).retryAfterMs).toBe(60_000);
  });

  it("reports a server error on create as unknown", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(fail(500, 10001));
    const create = operation([
      {
        tag: "10001 unknown",
        matchers: [{ code: 10001, status: 500 }],
        action: "fail",
      },
    ]);

    await expect(sendCreate(create, {})).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("fails a server error that can't have taken effect, without reporting the create as unknown", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(fail(500, 10001));
    const create = operation([
      {
        tag: "10001 unknown",
        matchers: [{ code: 10001, status: 500 }],
        action: { message: "Refused" },
        notApplied: true,
      },
    ]);

    const error = await sendCreate(create, {}).catch((error: unknown) => error);

    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(String(error)).toMatch(/Refused/);
  });
});

describe("withoutNulls", () => {
  it("leaves out null members, inside objects and lists", () => {
    expect(
      withoutNulls({ a: null, b: { c: null, d: 1 }, e: [{ f: null }] }),
    ).toEqual({ b: { d: 1 }, e: [{}] });
  });
});
