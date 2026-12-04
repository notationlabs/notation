import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";
import {
  call,
  CloudflareError,
  CloudflareNetworkError,
  CloudflareTimeoutError,
} from "@notation/blueprints/cloudflare/transport";
import type { BlueprintError, ErrorKind } from "@notation/blueprints";
import {
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
  type KnownError,
  type KnownErrorKind,
} from "@notation/resource";
import { send, sendCreate } from "src/api/send";

const fail = (status: number, code: number, message: string) =>
  Response.json(
    { success: false, errors: [{ code, message }], messages: [], result: null },
    { status },
  );

const answer = (response: Response) =>
  vi.spyOn(globalThis, "fetch").mockResolvedValue(response);

const createThing = () =>
  call("POST /accounts/{id}/things", { path: { id: "acc" } });

const errors = [
  { kind: "already exists", code: "10004", status: 409, message: "Exists." },
  { kind: "retry", code: "10073", status: 409, message: "Blocked." },
  { kind: "not found", code: "10006", status: 404, message: "Missing." },
  { kind: "invalid input", code: "10001", status: 500, message: "Internal." },
  {
    kind: "invalid input",
    code: "10002",
    status: 500,
    message: "Refused.",
    callMayHaveApplied: false,
  },
  {
    kind: "invalid input",
    code: "10003",
    status: 400,
    message: "Half done.",
    callMayHaveApplied: true,
  },
] as const;

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("send", () => {
  it("returns the answer of the call", async () => {
    answer(Response.json({ success: true, errors: [], result: { id: 1 } }));

    await expect(send(createThing, errors)).resolves.toMatchObject({
      result: { id: 1 },
    });
  });

  it("returns the value of the action for the error's kind", async () => {
    answer(fail(404, 10006, "Missing."));

    await expect(
      send(createThing, errors, { "not found": "return undefined" }),
    ).resolves.toBeUndefined();
  });

  it("takes the action for the error's code over the action for its kind", async () => {
    answer(fail(404, 10006, "Missing."));

    const error = await failure(
      send(createThing, errors, {
        "not found": "return undefined",
        "10006": { message: "Explained" },
      }),
    );

    expect(String(error)).toBe("Error: Explained");
  });

  it("throws an error that the blueprint doesn't list with the method, the path, the status and the code", async () => {
    answer(fail(400, 7, "Other."));

    const error = await failure(send(createThing, errors));

    expect(String(error)).toBe(
      "Error: Cloudflare API POST /accounts/acc/things failed with status 400 and code 7: Other.",
    );
    expect((error as Error).cause).toBeInstanceOf(CloudflareError);
    expect((error as Error).cause).toMatchObject({ code: "7", status: 400 });
  });

  it("throws an error that isn't from Cloudflare unchanged", async () => {
    const thrown = new TypeError("not a fetch failure");

    expect(await failure(send(() => Promise.reject(thrown), errors))).toBe(
      thrown,
    );
  });

  it("throws a pending error after a retry error", async () => {
    answer(fail(409, 10073, "Blocked."));

    const error = await failure(send(createThing, errors));

    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect((error as ResourceOperationPendingError).retryAfterMs).toBe(10_000);
    expect((error as Error).message).toBe(
      "Cloudflare API POST /accounts/acc/things failed with status 409 and code 10073: Blocked.",
    );
    expect((error as Error).cause).toBeInstanceOf(CloudflareError);
  });

  it("fails an already-exists error of a call that is not a create", async () => {
    answer(fail(409, 10004, "Exists."));

    const error = await failure(send(createThing, errors));

    expect((error as Error).message).toMatch(/status 409 and code 10004: /);
    expect((error as Error).cause).toMatchObject({ code: "10004" });
  });

  it("throws a throttled pending error when Cloudflare reports a rate limit", async () => {
    answer(
      fail(400, 971, "Please wait and consider throttling your request speed"),
    );

    const error = await failure(send(createThing, errors));

    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect((error as ResourceOperationPendingError).throttled).toBe(true);
    expect((error as Error).message).toBe(
      "Cloudflare API POST /accounts/acc/things is rate limited",
    );
  });

  it("asks for the API token before the call", async () => {
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
    const fetch = answer(fail(404, 10006, "Missing."));

    await expect(send(createThing, errors)).rejects.toThrow(
      /Set CLOUDFLARE_API_TOKEN/,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("can return undefined only when an action is return undefined", () => {
    const answer = async () => 1;

    expectTypeOf(send(answer, errors)).toEqualTypeOf<Promise<number>>();
    expectTypeOf(
      send(answer, errors, { "10001": { message: "Refused" } }),
    ).toEqualTypeOf<Promise<number>>();
    expectTypeOf(
      send(answer, errors, { "not found": "return undefined" }),
    ).toEqualTypeOf<Promise<number | undefined>>();
    expectTypeOf(
      sendCreate(answer, errors, { "already exists": { message: "Exists" } }),
    ).toEqualTypeOf<Promise<number>>();
  });

  it("refuses an action for a kind or code that the errors don't have", () => {
    // @ts-expect-error "gone" is not a kind or a code of the errors.
    void send(async () => {}, errors, { gone: "return undefined" });
  });
});

describe("sendCreate", () => {
  it("takes over the existing resource after an already-exists error", async () => {
    answer(fail(409, 10004, "Exists."));

    const error = await failure(sendCreate(createThing, errors));

    expect(error).toBeInstanceOf(ResourceAlreadyExistsError);
  });

  it("fails an already-exists error with the message of its action", async () => {
    answer(fail(409, 10004, "Exists."));

    const error = await failure(
      sendCreate(createThing, errors, {
        "already exists": { message: "Explained" },
      }),
    );

    expect(String(error)).toBe("Error: Explained");
  });

  it("reports a server error that the blueprint doesn't list as unknown", async () => {
    answer(fail(500, 1, "Internal."));

    const error = await failure(sendCreate(createThing, errors));

    expect(error).toBeInstanceOf(ResourceCreationUnknownError);
  });

  it("reports a network failure as unknown", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new TypeError("fetch failed"),
    );

    const error = await failure(sendCreate(createThing, errors));

    expect(error).toBeInstanceOf(ResourceCreationUnknownError);
    expect((error as Error).cause).toBeInstanceOf(CloudflareNetworkError);
  });

  it("reports a timeout as unknown", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal!.reason),
          ),
        ),
    );

    const error = await failure(
      sendCreate(
        () =>
          call(
            "POST /accounts/{id}/things",
            { path: { id: "acc" } },
            { timeoutMs: 1 },
          ),
        errors,
      ),
    );

    expect(error).toBeInstanceOf(ResourceCreationUnknownError);
    expect((error as Error).cause).toBeInstanceOf(CloudflareTimeoutError);
  });

  it("fails an error that isn't from Cloudflare unchanged", async () => {
    const thrown = new TypeError("not a fetch failure");

    const error = await failure(
      sendCreate(() => Promise.reject(thrown), errors),
    );

    expect(error).toBe(thrown);
  });

  it("fails a server error that the blueprint says changed nothing", async () => {
    answer(fail(500, 10002, "Refused."));

    const error = await failure(sendCreate(createThing, errors));

    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect((error as Error).cause).toMatchObject({
      code: "10002",
      status: 500,
    });
  });

  it("reports an error that the blueprint says may have changed the resource as unknown", async () => {
    answer(fail(400, 10003, "Half done."));

    const error = await failure(sendCreate(createThing, errors));

    expect(error).toBeInstanceOf(ResourceCreationUnknownError);
  });

  it("applies the action to a server error that the blueprint says refused the call", async () => {
    answer(fail(500, 10001, "Internal."));

    const error = await failure(
      sendCreate(createThing, errors, { "10001": { message: "Refused" } }),
    );

    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(String(error)).toBe("Error: Refused");
  });
});

describe("the errors of a blueprint", () => {
  it("are the errors that actOnError takes, with the same kinds", () => {
    expectTypeOf<BlueprintError>().toExtend<KnownError>();
    expectTypeOf<ErrorKind>().toEqualTypeOf<KnownErrorKind>();
  });
});
