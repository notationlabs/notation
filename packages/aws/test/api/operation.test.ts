import { describe, expect, it } from "vitest";
import { ResourceNotFoundException } from "@aws-sdk/client-cloudwatch-logs";
import {
  matchFailure,
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
} from "@notation/resource";
import {
  failureOf,
  send,
  sendCreate,
  type Operation,
  type OperationError,
} from "src/api/operation";

class CreateThingCommand {
  constructor(readonly input: object) {}
}

const serviceError = (name: string, status: number, message = "failed") =>
  Object.assign(new Error(message), {
    name,
    $metadata: { httpStatusCode: status },
  });

// An operation whose client answers each command with `answer`.
const operation = (
  errors: readonly OperationError[],
  answer: (command: CreateThingCommand) => unknown,
) =>
  ({
    name: "CreateThing",
    client: () => ({
      send: async (command: CreateThingCommand) => answer(command),
    }),
    command: CreateThingCommand,
    input: (input: { thingName: string }) => ({ name: input.thingName }),
    errors,
  }) as const satisfies Operation;

const failWith = (error: Error) => () => {
  throw error;
};

const matchError = (errors: readonly OperationError[], error: Error) =>
  matchFailure(errors, failureOf(error)!);

describe("the error that a service error matches", () => {
  const errors = [
    {
      tag: "InvalidParameterException invalid input",
      matchers: [{ code: "InvalidParameterException", status: 400 }],
      action: "fail",
    },
    {
      tag: "InvalidParameterException refused",
      matchers: [
        {
          code: "InvalidParameterException",
          status: 400,
          message: { matches: "^LogGroup has delete protection enabled\\." },
        },
      ],
      action: "fail",
    },
  ] as const;

  it("matches an error by its name and status", () => {
    expect(
      matchError(errors, serviceError("InvalidParameterException", 400))?.tag,
    ).toBe("InvalidParameterException invalid input");
  });

  it("tells errors with the same name apart by their message", () => {
    const error = serviceError(
      "InvalidParameterException",
      400,
      "LogGroup has delete protection enabled. Disable it first.",
    );

    expect(matchError(errors, error)?.tag).toBe(
      "InvalidParameterException refused",
    );
  });

  it("matches nothing for an error with another name", () => {
    expect(
      matchError(errors, serviceError("ValidationException", 400)),
    ).toBeUndefined();
  });
});

describe("send", () => {
  it("sends the command with the operation's input, and returns the output", async () => {
    let sent: CreateThingCommand | undefined;
    const create = operation([], (command) => {
      sent = command;
      return { ok: true };
    });

    expect(await send(create, { thingName: "a" })).toEqual({ ok: true });
    expect(sent).toBeInstanceOf(CreateThingCommand);
    expect(sent!.input).toEqual({ name: "a" });
  });

  it("returns the value of a matching error's value action", async () => {
    const read = operation(
      [
        {
          tag: "ResourceNotFoundException not found",
          matchers: [{ code: "ResourceNotFoundException" }],
          action: { value: undefined },
        },
      ],
      failWith(serviceError("ResourceNotFoundException", 400)),
    );

    expect(await send(read, { thingName: "a" })).toBeUndefined();
  });

  it("throws a pending error with the delay for a retry action", async () => {
    const retry = operation(
      [
        {
          tag: "OperationAbortedException retry",
          matchers: [{ code: "OperationAbortedException" }],
          action: { retryAfterSeconds: 10 },
        },
      ],
      failWith(serviceError("OperationAbortedException", 400)),
    );

    const error = await send(retry, { thingName: "a" }).catch(
      (error: unknown) => error,
    );

    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect((error as ResourceOperationPendingError).retryAfterMs).toBe(10_000);
  });

  it("matches an error of the SDK's own exception class", async () => {
    const read = operation(
      [
        {
          tag: "ResourceNotFoundException not found",
          matchers: [{ code: "ResourceNotFoundException", status: 400 }],
          action: { value: undefined },
        },
      ],
      failWith(
        new ResourceNotFoundException({
          message: "The specified log group does not exist.",
          $metadata: { httpStatusCode: 400 },
        }),
      ),
    );

    expect(await send(read, { thingName: "a" })).toBeUndefined();
  });

  it("throws a network error unchanged, also with the metadata that the retry middleware adds", async () => {
    const network = Object.assign(new Error("reset"), {
      code: "ECONNRESET",
      $metadata: { attempts: 3, totalRetryDelay: 600 },
    });
    const create = operation(
      [
        {
          tag: "reset",
          matchers: [{ message: "reset" }],
          action: { value: 1 },
        },
      ],
      failWith(network),
    );

    await expect(send(create, { thingName: "a" })).rejects.toBe(network);
  });
});

describe("sendCreate", () => {
  it("reports a network error as unknown", async () => {
    const network = Object.assign(new Error("reset"), {
      code: "ECONNRESET",
      $metadata: { attempts: 3 },
    });
    const create = operation([], failWith(network));

    await expect(sendCreate(create, { thingName: "a" })).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("throws an already-exists error for an alreadyExists action", async () => {
    const create = operation(
      [
        {
          tag: "ResourceAlreadyExistsException already exists",
          matchers: [{ code: "ResourceAlreadyExistsException" }],
          action: "alreadyExists",
        },
      ],
      failWith(serviceError("ResourceAlreadyExistsException", 400)),
    );

    await expect(sendCreate(create, { thingName: "a" })).rejects.toBeInstanceOf(
      ResourceAlreadyExistsError,
    );
  });

  it("reports a server error as unknown", async () => {
    const create = operation(
      [
        {
          tag: "ServiceUnavailableException retry",
          matchers: [{ code: "ServiceUnavailableException" }],
          action: "fail",
        },
      ],
      failWith(serviceError("ServiceUnavailableException", 503)),
    );

    await expect(sendCreate(create, { thingName: "a" })).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("fails a server error that can't have taken effect, without reporting the create as unknown", async () => {
    const create = operation(
      [
        {
          tag: "ServiceUnavailableException refused",
          matchers: [{ code: "ServiceUnavailableException" }],
          action: { message: "Refused" },
          notApplied: true,
        },
      ],
      failWith(serviceError("ServiceUnavailableException", 503)),
    );

    const error = await sendCreate(create, { thingName: "a" }).catch(
      (error: unknown) => error,
    );

    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(String(error)).toBe("Error: Refused");
  });
});
