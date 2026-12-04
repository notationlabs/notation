import { describe, expect, expectTypeOf, it } from "vitest";
import {
  ResourceAlreadyExistsException,
  ResourceNotFoundException,
} from "@aws-sdk/client-cloudwatch-logs";
import type { BlueprintError, ErrorKind } from "@notation/blueprints";
import {
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
  type KnownError,
  type KnownErrorKind,
} from "@notation/resource";
import { send, sendCreate } from "src/api/send";

const serviceError = (name: string, status: number, message: string) =>
  Object.assign(new Error(message), {
    name,
    $metadata: { httpStatusCode: status },
  });

const errors = [
  {
    kind: "refused",
    code: "InvalidParameterException",
    status: 400,
    message: "LogGroup has delete protection enabled.",
  },
  { kind: "invalid input", code: "InvalidParameterException", status: 400 },
  {
    kind: "not found",
    code: "ResourceNotFoundException",
    status: 400,
    message: "The specified log group does not exist.",
  },
  {
    kind: "already exists",
    code: "ResourceAlreadyExistsException",
    status: 400,
    message: "The specified log group already exists",
  },
  { kind: "retry", code: "ThrottlingException", message: "Rate exceeded" },
  { kind: "retry", code: "ServiceUnavailableException" },
  {
    kind: "invalid input",
    code: "InternalFailure",
    status: 500,
    callMayHaveApplied: false,
  },
] as const;

const failWith = (error: unknown) => async () => {
  throw error;
};

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe("send", () => {
  it("returns the result of the call", async () => {
    await expect(send(async () => ({ ok: true }), errors)).resolves.toEqual({
      ok: true,
    });
  });

  it("returns the value of the action for the error's kind, for an SDK exception", async () => {
    const error = new ResourceNotFoundException({
      message: "The specified log group does not exist.",
      $metadata: { httpStatusCode: 400 },
    });

    await expect(
      send(failWith(error), errors, { "not found": "return undefined" }),
    ).resolves.toBeUndefined();
  });

  it("tells two errors with one code apart by their message", async () => {
    const protectedGroup = serviceError(
      "InvalidParameterException",
      400,
      "LogGroup has delete protection enabled.",
    );
    const invalid = serviceError(
      "InvalidParameterException",
      400,
      "1 validation error detected",
    );
    const actions = {
      refused: { message: "Protected" },
      "invalid input": { message: "Invalid" },
    };

    expect(
      String(await failure(send(failWith(protectedGroup), errors, actions))),
    ).toBe("Error: Protected");
    expect(
      String(await failure(send(failWith(invalid), errors, actions))),
    ).toBe("Error: Invalid");
  });

  it("throws a throttled pending error for a retry error", async () => {
    const error = await failure(
      send(
        failWith(serviceError("ThrottlingException", 400, "Rate exceeded")),
        errors,
      ),
    );

    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect((error as ResourceOperationPendingError).throttled).toBe(true);
  });

  it("throws an error that the blueprint doesn't list unchanged", async () => {
    const error = serviceError("AccessDeniedException", 400, "Denied");

    expect(await failure(send(failWith(error), errors))).toBe(error);
  });

  it("throws a network error unchanged", async () => {
    const error = Object.assign(new Error("socket hang up"), {
      code: "ECONNRESET",
    });

    expect(await failure(send(failWith(error), errors))).toBe(error);
  });
});

describe("the result of send", () => {
  it("can be undefined only when an action is return undefined", () => {
    const answer = async () => 1;

    expectTypeOf(send(answer, errors)).toEqualTypeOf<Promise<number>>();
    expectTypeOf(
      send(answer, errors, { refused: { message: "Refused" } }),
    ).toEqualTypeOf<Promise<number>>();
    expectTypeOf(
      send(answer, errors, { "not found": "return undefined" }),
    ).toEqualTypeOf<Promise<number | undefined>>();
  });
});

describe("sendCreate", () => {
  it("takes over the existing resource after an already-exists error", async () => {
    const error = new ResourceAlreadyExistsException({
      message: "The specified log group already exists",
      $metadata: { httpStatusCode: 400 },
    });

    expect(await failure(sendCreate(failWith(error), errors))).toBeInstanceOf(
      ResourceAlreadyExistsError,
    );
  });

  it("reports a server error as unknown, also when the blueprint lists it as a retry", async () => {
    const error = serviceError("ServiceUnavailableException", 503, "Down");

    expect(await failure(sendCreate(failWith(error), errors))).toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("reports a network error as unknown", async () => {
    const error = Object.assign(new Error("socket hang up"), {
      code: "ECONNRESET",
    });

    expect(await failure(sendCreate(failWith(error), errors))).toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("fails a server error that the blueprint says changed nothing", async () => {
    const error = serviceError("InternalFailure", 500, "Internal");

    expect(await failure(sendCreate(failWith(error), errors))).toBe(error);
  });

  it("fails an error that says the service refused the create", async () => {
    const error = serviceError("InvalidParameterException", 400, "Invalid");

    expect(await failure(sendCreate(failWith(error), errors))).toBe(error);
  });
});

describe("the errors of a blueprint", () => {
  it("are the errors that actOnError takes, with the same kinds", () => {
    expectTypeOf<BlueprintError>().toExtend<KnownError>();
    expectTypeOf<ErrorKind>().toEqualTypeOf<KnownErrorKind>();
  });
});
