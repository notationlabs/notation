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

// The error that a call throws, and then the error that `map` throws for it.
async function mapped(
  call: () => Promise<unknown>,
  map: (e: unknown) => never,
) {
  const error = await call().then(
    () => expect.unreachable("the call succeeded"),
    (error: unknown) => error,
  );
  try {
    map(error);
  } catch (thrown) {
    return { error, thrown };
  }
  return expect.unreachable("the mapper returned");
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
  it("throws an error that the blueprint doesn't list unchanged", async () => {
    answer(fail(400, 7, "Other."));

    const { error, thrown } = await mapped(createBucket, mapToStandardError);

    expect(thrown).toBe(error);
    expect(thrown).toBeInstanceOf(CloudflareError);
    expect((thrown as Error).message).toBe("Other.");
  });

  it("throws a pending error after a retry error", async () => {
    answer(
      fail(
        409,
        10073,
        "Bucket was deleted at 1; same-name recreation is blocked until 2",
      ),
    );

    const { error, thrown } = await mapped(createBucket, mapToStandardError);

    expect(thrown).toBeInstanceOf(ResourceOperationPendingError);
    expect((thrown as ResourceOperationPendingError).retryAfterMs).toBe(10_000);
    expect((thrown as Error).cause).toBe(error);
  });

  it("throws a throttled pending error when Cloudflare reports a rate limit", async () => {
    answer(
      fail(400, 971, "Please wait and consider throttling your request speed"),
    );

    const { error, thrown } = await mapped(createBucket, mapToStandardError);

    expect(thrown).toBeInstanceOf(ResourceOperationPendingError);
    expect(thrown).toMatchObject({
      throttled: true,
      retryAfterMs: 5_000,
      message: "Please wait and consider throttling your request speed",
    });
    expect((thrown as Error).cause).toBe(error);
  });

  it("doesn't take over after an already-exists error", async () => {
    answer(
      fail(
        409,
        10004,
        "The bucket you tried to create already exists, and you own it.",
      ),
    );

    const { error, thrown } = await mapped(createBucket, mapToStandardError);

    expect(thrown).toBe(error);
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

    const { thrown } = await mapped(createBucket, mapToStandardCreateError);

    expect(thrown).toBeInstanceOf(ResourceAlreadyExistsError);
  });

  it("reports a server error that the blueprint doesn't list as unknown", async () => {
    answer(fail(500, 1, "Internal."));

    const { error, thrown } = await mapped(
      createBucket,
      mapToStandardCreateError,
    );

    expect(thrown).toBeInstanceOf(ResourceCreationUnknownError);
    expect((thrown as Error).cause).toBe(error);
  });

  it("reports a network failure as unknown", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new TypeError("fetch failed"),
    );

    const { thrown } = await mapped(createBucket, mapToStandardCreateError);

    expect(thrown).toBeInstanceOf(ResourceCreationUnknownError);
    expect((thrown as Error).cause).toBeInstanceOf(CloudflareNetworkError);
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

    const { thrown } = await mapped(create, mapToStandardCreateError);

    expect(thrown).toBeInstanceOf(ResourceCreationUnknownError);
    expect((thrown as Error).cause).toBeInstanceOf(CloudflareCancelledError);
  });

  it("throws an error that came before the call unchanged", async () => {
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "");

    const { error, thrown } = await mapped(
      createBucket,
      mapToStandardCreateError,
    );

    expect(thrown).toBe(error);
  });

  it("throws a path value that can't be sent unchanged, without a request", async () => {
    const fetch = answer(fail(500, 1, "Internal."));
    const create = () => r2.createBucket({ account_id: "", name: "photos" });

    const { error, thrown } = await mapped(create, mapToStandardCreateError);

    expect(fetch).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(CloudflareInvalidInputError);
    expect(thrown).toBe(error);
  });

  it("throws a missing token from the client unchanged", () => {
    const error = new CloudflarePermissionError({
      call: "POST /accounts/{account_id}/r2/buckets",
      path: "/accounts/{account_id}/r2/buckets",
      message: "No Cloudflare API token",
    });

    expect(() => mapToStandardCreateError(error)).toThrow(error);
  });

  it("throws a refused create unchanged", async () => {
    answer(fail(400, 10005, "The specified bucket name is not valid."));

    const { error, thrown } = await mapped(
      createBucket,
      mapToStandardCreateError,
    );

    expect(thrown).toBe(error);
  });

  it("throws a pending error, not an unknown create, for a rate limit", async () => {
    answer(
      fail(500, 971, "Please wait and consider throttling your request speed"),
    );

    const { thrown } = await mapped(createBucket, mapToStandardCreateError);

    expect(thrown).toBeInstanceOf(ResourceOperationPendingError);
  });

  it("throws an error that isn't from Cloudflare unchanged", () => {
    const error = new TypeError("not a fetch failure");

    expect(() => mapToStandardCreateError(error)).toThrow(error);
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

    const { error, thrown } = await mapped(createBucket, mapToCreatedError);

    expect(thrown).toBeInstanceOf(ResourceCreationUnknownError);
    expect((thrown as Error).cause).toBe(error);
  });
});
