import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CloudflareCancelledError,
  CloudflareError,
  CloudflareInvalidInputError,
  CloudflareNetworkError,
  CloudflarePermissionError,
} from "@notation/blueprints-cloudflare";
import {
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
} from "@notation/resource";
import {
  mapToCreatedError,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/api/errors";
import { r2 } from "src/api/r2";

const fail = (status: number, code: number, message: string) =>
  Response.json(
    { success: false, errors: [{ code, message }], messages: [], result: null },
    { status },
  );

const answer = (response: Response) =>
  vi.spyOn(globalThis, "fetch").mockResolvedValue(response);

const createBucket = () =>
  r2.createBucket({ account_id: "acc", name: "photos" });

// The error that a call throws, and then the error that `map` returns for it.
async function mapped(
  call: () => Promise<unknown>,
  map: (e: unknown) => unknown,
) {
  const error = await call().then(
    () => expect.unreachable("the call succeeded"),
    (error: unknown) => error,
  );
  return { error, result: map(error) };
}

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("the R2 client", () => {
  it("asks for the API token before the call", async () => {
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
    const fetch = answer(fail(404, 10006, "Missing."));

    await expect(createBucket()).rejects.toThrow(/Set CLOUDFLARE_API_TOKEN/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("mapToStandardError", () => {
  it("returns an error that the blueprint doesn't list unchanged", async () => {
    answer(fail(400, 7, "Other."));

    const { error, result } = await mapped(createBucket, mapToStandardError);

    expect(result).toBe(error);
    expect(result).toBeInstanceOf(CloudflareError);
    expect((result as Error).message).toBe("Other.");
  });

  it("returns a pending error after a retry error", async () => {
    answer(
      fail(
        409,
        10073,
        "Bucket was deleted at 1; same-name recreation is blocked until 2",
      ),
    );

    const { error, result } = await mapped(createBucket, mapToStandardError);

    expect(result).toBeInstanceOf(ResourceOperationPendingError);
    expect((result as ResourceOperationPendingError).retryAfterMs).toBe(10_000);
    expect((result as Error).cause).toBe(error);
  });

  it("returns a throttled pending error when Cloudflare reports a rate limit", async () => {
    answer(
      fail(400, 971, "Please wait and consider throttling your request speed"),
    );

    const { error, result } = await mapped(createBucket, mapToStandardError);

    expect(result).toBeInstanceOf(ResourceOperationPendingError);
    expect(result).toMatchObject({
      throttled: true,
      retryAfterMs: 5_000,
      message: "Please wait and consider throttling your request speed",
    });
    expect((result as Error).cause).toBe(error);
  });

  it("doesn't take over after an already-exists error", async () => {
    answer(
      fail(
        409,
        10004,
        "The bucket you tried to create already exists, and you own it.",
      ),
    );

    const { error, result } = await mapped(createBucket, mapToStandardError);

    expect(result).toBe(error);
  });
});

describe("mapToStandardCreateError", () => {
  it("takes over the existing resource after an already-exists error", async () => {
    answer(
      fail(
        409,
        10004,
        "The bucket you tried to create already exists, and you own it.",
      ),
    );

    const { result } = await mapped(createBucket, mapToStandardCreateError);

    expect(result).toBeInstanceOf(ResourceAlreadyExistsError);
  });

  it("reports a server error that the blueprint doesn't list as unknown", async () => {
    answer(fail(500, 1, "Internal."));

    const { error, result } = await mapped(
      createBucket,
      mapToStandardCreateError,
    );

    expect(result).toBeInstanceOf(ResourceCreationUnknownError);
    expect((result as Error).cause).toBe(error);
  });

  it("reports a network failure as unknown", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new TypeError("fetch failed"),
    );

    const { result } = await mapped(createBucket, mapToStandardCreateError);

    expect(result).toBeInstanceOf(ResourceCreationUnknownError);
    expect((result as Error).cause).toBeInstanceOf(CloudflareNetworkError);
  });

  it("reports a cancelled create as unknown", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((_, init) => {
      const signal = init?.signal;
      return new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    });
    const controller = new AbortController();
    const create = () => {
      const call = r2.createBucket(
        { account_id: "acc", name: "photos" },
        { abortSignal: controller.signal },
      );
      setTimeout(() => controller.abort(), 0);
      return call;
    };

    const { result } = await mapped(create, mapToStandardCreateError);

    expect(result).toBeInstanceOf(ResourceCreationUnknownError);
    expect((result as Error).cause).toBeInstanceOf(CloudflareCancelledError);
  });

  it("returns an error that came before the call unchanged", async () => {
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "");

    const { error, result } = await mapped(
      createBucket,
      mapToStandardCreateError,
    );

    expect(result).toBe(error);
  });

  it("returns a path value that can't be sent unchanged, without a request", async () => {
    const fetch = answer(fail(500, 1, "Internal."));
    const create = () => r2.createBucket({ account_id: "", name: "photos" });

    const { error, result } = await mapped(create, mapToStandardCreateError);

    expect(fetch).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(CloudflareInvalidInputError);
    expect(result).toBe(error);
  });

  it("returns a missing token from the client unchanged", () => {
    const error = new CloudflarePermissionError({
      call: "POST /accounts/{account_id}/r2/buckets",
      path: "/accounts/{account_id}/r2/buckets",
      message: "No Cloudflare API token",
    });

    expect(mapToStandardCreateError(error)).toBe(error);
  });

  it("returns a refused create unchanged", async () => {
    answer(fail(400, 10005, "The specified bucket name is not valid."));

    const { error, result } = await mapped(
      createBucket,
      mapToStandardCreateError,
    );

    expect(result).toBe(error);
  });

  it("returns a pending error, not an unknown create, for a rate limit", async () => {
    answer(
      fail(500, 971, "Please wait and consider throttling your request speed"),
    );

    const { result } = await mapped(createBucket, mapToStandardCreateError);

    expect(result).toBeInstanceOf(ResourceOperationPendingError);
  });

  it("returns an error that isn't from Cloudflare unchanged", () => {
    const error = new TypeError("not a fetch failure");

    expect(mapToStandardCreateError(error)).toBe(error);
  });
});

describe("mapToCreatedError", () => {
  it("reports every error as an unknown create", async () => {
    answer(
      fail(
        409,
        10073,
        "Bucket was deleted at 1; same-name recreation is blocked until 2",
      ),
    );

    const { error, result } = await mapped(createBucket, mapToCreatedError);

    expect(result).toBeInstanceOf(ResourceCreationUnknownError);
    expect((result as Error).cause).toBe(error);
  });
});
