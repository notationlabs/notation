import { describe, expect, it } from "vitest";
import {
  defineHttpSend,
  defineSend,
  matchFailure,
  ResourceCreationUnknownError,
  type AnyOperation,
  type Failure,
  type HttpOperation,
  type HttpRequest,
  type OperationError,
  type ErrorMatcher,
} from "src";

class ProviderError extends Error {
  constructor(readonly failure: Failure<number>) {
    super("failed");
  }
}

const failureOf = (error: unknown) =>
  error instanceof ProviderError ? error.failure : undefined;

const failed = (
  status: number,
  errors: Failure<number>["errors"] = [],
): Failure<number> => ({ status, errors, mayHaveApplied: status >= 500 });

// Reports a create as unknown when the provider's failure may have applied.
const create =
  <Result>(call: () => Promise<Result>) =>
  async () => {
    try {
      return await call();
    } catch (error) {
      if (!failureOf(error)?.mayHaveApplied) throw error;
      throw new ResourceCreationUnknownError("unknown", { cause: error });
    }
  };

describe("matchFailure", () => {
  const errors: OperationError<ErrorMatcher<number>>[] = [
    { tag: "Exists", matchers: [{ code: 7, status: 409 }], action: "fail" },
    {
      tag: "Invalid",
      matchers: [{ status: 400, message: { matches: "^Bad: " } }],
      action: "fail",
    },
    { tag: "Gone", matchers: [{ status: 410 }], action: "fail" },
  ];

  it("matches an error by its code and status", () => {
    const failure = failed(409, [{ code: 7, message: "exists" }]);

    expect(matchFailure(errors, failure)?.tag).toBe("Exists");
  });

  it("matches when any error of the failure matches", () => {
    const failure = failed(409, [
      { code: 1, message: "other" },
      { code: 7, message: "exists" },
    ]);

    expect(matchFailure(errors, failure)?.tag).toBe("Exists");
  });

  it("matches an error without a code by its status and message", () => {
    const failure = failed(400, [{ message: "Bad: jurisdiction" }]);

    expect(matchFailure(errors, failure)?.tag).toBe("Invalid");
  });

  it("matches a matcher on the status against a failure without errors", () => {
    expect(matchFailure(errors, failed(410))?.tag).toBe("Gone");
  });

  it("matches nothing for a code that no matcher has", () => {
    const failure = failed(409, [{ code: 8, message: "other" }]);

    expect(matchFailure(errors, failure)).toBeUndefined();
  });
});

describe("defineSend", () => {
  type Operation = AnyOperation<number> & {
    readonly run: (input: any) => unknown;
  };

  const { send, sendCreate } = defineSend<Operation, number, "run">({
    call: async (operation, input) => operation.run(input),
    failure: failureOf,
    create,
  });

  const operation = (
    run: Operation["run"],
    errors: Operation["errors"] = [],
  ): Operation => ({ name: "Thing", run, errors });

  const failWith = (error: Error) => () => {
    throw error;
  };

  it("returns the result of the call", async () => {
    const double = operation((input: number) => input * 2);

    expect(await send(double, 2)).toBe(4);
  });

  it("applies the action of the error that the failure matches", async () => {
    const missing = operation(failWith(new ProviderError(failed(404))), [
      { tag: "Missing", matchers: [{ status: 404 }], action: { value: null } },
    ]);

    expect(await send(missing, {})).toBeNull();
  });

  it("throws the provider's error when no error matches", async () => {
    const error = new ProviderError(failed(400));

    await expect(send(operation(failWith(error)), {})).rejects.toBe(error);
  });

  it("throws an error that is not an answer of the provider, unchanged", async () => {
    const error = new TypeError("fetch failed");
    const anything = operation(failWith(error), [
      { tag: "Any", matchers: [{ status: 500 }], action: { value: null } },
    ]);

    await expect(send(anything, {})).rejects.toBe(error);
  });

  it("throws a failure that may have applied, without the matching action", async () => {
    const error = new ProviderError(failed(500));
    const unavailable = operation(failWith(error), [
      { tag: "Down", matchers: [{ status: 500 }], action: { value: null } },
    ]);

    await expect(send(unavailable, {})).rejects.toBe(error);
  });

  it("reports a create that may have applied as unknown", async () => {
    const down = operation(failWith(new ProviderError(failed(500))));

    await expect(sendCreate(down, {})).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });
});

describe("defineHttpSend", () => {
  const requests: HttpRequest[] = [];
  const { send } = defineHttpSend<number>({
    request: async (request) => {
      requests.push(request);
      return { id: "a" };
    },
    failure: failureOf,
    create,
  });

  it("builds the request from the operation and the input", async () => {
    const update = {
      name: "UpdateThing",
      method: "PUT",
      path: (input: { id: string }) => `/things/${input.id}`,
      headers: (input: { id: string; tag?: string }) => ({
        "x-id": input.id,
        "x-tag": input.tag,
      }),
      body: (input: { id: string }) => ({ thing: input.id }),
      errors: [],
    } as const satisfies HttpOperation<number>;

    expect(await send(update, { id: "a" })).toEqual({ id: "a" });
    expect(requests).toEqual([
      {
        method: "PUT",
        path: "/things/a",
        headers: { "x-id": "a" },
        body: { thing: "a" },
      },
    ]);
  });
});
