import { afterEach, describe, expect, it } from "vitest";
import {
  clearSecretValues,
  recordSecretValue,
  scrubError,
  scrubSecretValues,
  valueScrubber,
} from "../src";

afterEach(() => clearSecretValues());

describe("scrubSecretValues", () => {
  it("leaves text as it is when no value is recorded", () => {
    expect(scrubSecretValues("sk_live_123")).toBe("sk_live_123");
  });

  it("removes a recorded value, its base64 form and its JSON-escaped form", () => {
    const value = 'sk_"live"\n123';
    recordSecretValue(value);

    const base64 = Buffer.from(value).toString("base64");
    const escaped = JSON.stringify(value).slice(1, -1);
    expect(
      scrubSecretValues(`raw ${value}, base64 ${base64}, json ${escaped}`),
    ).toBe("raw <hidden>, base64 <hidden>, json <hidden>");
  });

  it("replaces a value that contains another value whole", () => {
    recordSecretValue("abc");
    recordSecretValue("abcdef");

    expect(scrubSecretValues("x abcdef y abc")).toBe("x <hidden> y <hidden>");
  });

  it("ignores an empty value", () => {
    recordSecretValue("");

    expect(scrubSecretValues("text")).toBe("text");
  });
});

describe("valueScrubber", () => {
  it("removes its own values, and a short one only as a whole word", () => {
    const scrub = valueScrubber(["production", "1", ""]);

    expect(scrub("status 401: 1 in production-2")).toBe(
      "status 401: <hidden> in <hidden>-2",
    );
    expect(scrubSecretValues("production")).toBe("production");
  });

  it("scrubs an error in place", () => {
    const cause = new Error("echoed production");
    const error = new TypeError("bad value production", { cause });

    expect(scrubError(error, valueScrubber(["production"]))).toBe(error);
    expect(error.message).toBe("bad value <hidden>");
    expect(cause.message).toBe("echoed <hidden>");
  });
});

describe("scrubError", () => {
  it("scrubs the message and stack of an error and of its causes, and keeps its class", () => {
    recordSecretValue("sk_live_123");
    class ApiError extends Error {}
    const cause = new Error("echoed sk_live_123");
    const error = new ApiError("failed with sk_live_123", { cause });
    const aggregate = new AggregateError([error], "many");

    expect(scrubError(aggregate)).toBe(aggregate);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).toBe("failed with <hidden>");
    expect(error.stack).not.toContain("sk_live_123");
    expect(cause.message).toBe("echoed <hidden>");
  });

  it("scrubs every string field, in nested objects and arrays too", () => {
    recordSecretValue("sk_live_123");
    class ProviderError extends Error {
      readonly body: unknown;
      readonly path = "/secrets/sk_live_123";
      constructor(body: unknown) {
        super("failed");
        this.body = body;
      }
    }
    const raw = new ProviderError('{"value":"sk_live_123"}');
    const parsed = new ProviderError({
      errors: [{ message: "bad value sk_live_123" }],
      result: { value: "sk_live_123", count: 1 },
    });
    const wrapper = new Error("wrapped", { cause: parsed }) as Error & {
      detail?: unknown;
    };
    wrapper.detail = { raw };

    scrubError(wrapper);

    expect(raw.body).toBe('{"value":"<hidden>"}');
    expect(raw.path).toBe("/secrets/<hidden>");
    expect(parsed.body).toEqual({
      errors: [{ message: "bad value <hidden>" }],
      result: { value: "<hidden>", count: 1 },
    });
    expect(JSON.stringify(wrapper.detail)).not.toContain("sk_live_123");
  });

  it("scrubs a thrown string", () => {
    recordSecretValue("sk_live_123");

    expect(scrubError("failed with sk_live_123")).toBe("failed with <hidden>");
  });

  it("leaves a frozen field and a getter as they are", () => {
    recordSecretValue("sk_live_123");
    const frozen = Object.freeze({ value: "sk_live_123" });
    let reads = 0;
    const error = Object.assign(new Error("x"), { frozen });
    Object.defineProperty(error, "lazy", {
      get: () => {
        reads += 1;
        return "sk_live_123";
      },
    });

    expect(() => scrubError(error)).not.toThrow();
    expect(frozen.value).toBe("sk_live_123");
    expect(reads).toBe(0);
  });

  it("stops at an error that holds itself", () => {
    recordSecretValue("sk_live_123");
    const error = new Error("sk_live_123") as Error & { cause?: unknown };
    error.cause = error;

    expect(scrubError(error).message).toBe("<hidden>");
  });
});
