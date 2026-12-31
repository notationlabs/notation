import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AwsAlreadyExistsError,
  AwsInvalidInputError,
  AwsUnavailableError,
} from "@notation/blueprints-aws-lambda";
import {
  ResourceAlreadyExistsError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  ValueValidationError,
} from "@notation/resource";
import { LambdaEventSourceMapping } from "src/resources/lambda/lambda-event-source-mapping";
import { lambdaError, mockLambda } from "./utils/lambda-client";

const queueArn = "arn:aws:sqs:eu-west-2:123456789012:orders";

function createMapping() {
  return new LambdaEventSourceMapping("orders-app-mapping", {
    config: { EventSourceArn: queueArn, FunctionName: "app" },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LambdaEventSourceMapping", () => {
  it("retries a create that fails while the role's permissions propagate", async () => {
    mockLambda({
      createEventSourceMapping: () => {
        throw lambdaError(
          AwsInvalidInputError,
          "CreateEventSourceMapping",
          {
            code: "InvalidParameterValueException",
            message:
              "The function execution role does not have permissions to call ReceiveMessage on SQS",
          },
          { kind: "invalid input", code: "InvalidParameterValueException" },
        );
      },
    });

    await expect(
      createMapping().create({ EventSourceArn: queueArn, FunctionName: "app" }),
    ).rejects.toMatchObject({
      message: "Waiting for Lambda to accept the role",
      advice: expect.stringContaining("permissions"),
      cause: expect.objectContaining({
        message: expect.stringContaining("ReceiveMessage"),
      }),
    });
  });

  it("reports a second mapping of a queue to the function as already existing", async () => {
    mockLambda({
      createEventSourceMapping: () => {
        throw lambdaError(
          AwsAlreadyExistsError,
          "CreateEventSourceMapping",
          {
            code: "ResourceConflictException",
            message:
              'An event source mapping with SQS arn (" ' +
              queueArn +
              ' ") and function (" app ") already exists. Please update or ' +
              "delete the existing mapping with UUID uuid-1",
            status: 409,
          },
          { kind: "already exists", code: "ResourceConflictException" },
        );
      },
    });

    await expect(
      createMapping().create({ EventSourceArn: queueArn, FunctionName: "app" }),
    ).rejects.toSatisfy(ResourceAlreadyExistsError.is);
  });

  it("creates the mapping with the params and nothing else", async () => {
    const calls = mockLambda({
      createEventSourceMapping: () => ({ UUID: "uuid-1" }),
    });

    await expect(
      createMapping().create({ EventSourceArn: queueArn, FunctionName: "app" }),
    ).resolves.toEqual({ UUID: "uuid-1" });

    expect(calls).toEqual([
      {
        method: "createEventSourceMapping",
        input: { EventSourceArn: queueArn, FunctionName: "app" },
      },
    ]);
  });

  it("finds the mapping from the event source to the function", async () => {
    const calls = mockLambda({
      listEventSourceMappings: ({ Marker }) =>
        Marker
          ? { EventSourceMappings: [{ UUID: "uuid-1" }] }
          : { EventSourceMappings: [], NextMarker: "page-2" },
    });

    await expect(
      createMapping().find!({ EventSourceArn: queueArn, FunctionName: "app" }),
    ).resolves.toEqual({ UUID: "uuid-1" });
    expect(calls[0]!.input).toEqual({
      EventSourceArn: queueArn,
      FunctionName: "app",
      Marker: undefined,
    });
  });

  it("reports no mapping when the function has none from the event source", async () => {
    mockLambda({
      listEventSourceMappings: () => ({ EventSourceMappings: [] }),
    });

    await expect(
      createMapping().find!({ EventSourceArn: queueArn, FunctionName: "app" }),
    ).rejects.toSatisfy(ResourceNotFoundError.is);
  });

  it("fails to find the mapping when the function has several from the event source, and names them", async () => {
    mockLambda({
      listEventSourceMappings: () => ({
        EventSourceMappings: [{ UUID: "uuid-1" }, { UUID: "uuid-2" }],
      }),
    });

    const found = createMapping().find!({
      EventSourceArn: queueArn,
      FunctionName: "app",
    });

    await expect(found).rejects.toThrow("uuid-1, uuid-2");
    await expect(found).rejects.not.toSatisfy(ResourceNotFoundError.is);
  });

  it("does not find a mapping that is being deleted", async () => {
    mockLambda({
      listEventSourceMappings: () => ({
        EventSourceMappings: [{ UUID: "uuid-1", State: "Deleting" }],
      }),
    });

    await expect(
      createMapping().find!({ EventSourceArn: queueArn, FunctionName: "app" }),
    ).rejects.toSatisfy(ResourceNotFoundError.is);
  });

  it("finds the mapping beside one that is being deleted", async () => {
    mockLambda({
      listEventSourceMappings: () => ({
        EventSourceMappings: [
          { UUID: "uuid-1", State: "Deleting" },
          { UUID: "uuid-2", State: "Creating" },
        ],
      }),
    });

    await expect(
      createMapping().find!({ EventSourceArn: queueArn, FunctionName: "app" }),
    ).resolves.toEqual({ UUID: "uuid-2" });
  });

  it("waits while the mapping is being created", async () => {
    mockLambda({
      getEventSourceMapping: () => ({ UUID: "uuid", State: "Creating" }),
    });

    await expect(
      createMapping().read!({ UUID: "uuid" }),
    ).rejects.toBeInstanceOf(ResourceOperationPendingError);
  });

  it("reads whether the mapping is enabled from its state", async () => {
    mockLambda({
      getEventSourceMapping: () => ({
        UUID: "uuid",
        EventSourceArn: queueArn,
        FunctionArn: "arn:aws:lambda:eu-west-2:123456789012:function:app",
        BatchSize: 10,
        MaximumBatchingWindowInSeconds: 0,
        State: "Disabled",
      }),
    });

    const result = await createMapping().read!({ UUID: "uuid" });

    expect(result).toMatchObject({ BatchSize: 10, Enabled: false });
  });

  it("resets a removed field to the API's default", async () => {
    const calls = mockLambda();

    await createMapping().update!(
      { UUID: "uuid" },
      {
        BatchSize: undefined,
        MaximumBatchingWindowInSeconds: undefined,
      } as any,
      { EventSourceArn: queueArn, FunctionName: "app" },
      {} as any,
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.input).toEqual({
      UUID: "uuid",
      BatchSize: 10,
      MaximumBatchingWindowInSeconds: 0,
    });
  });

  it("removes a removed response type and scaling config", async () => {
    const calls = mockLambda();

    await createMapping().update!(
      { UUID: "uuid" },
      { FunctionResponseTypes: undefined, ScalingConfig: undefined } as any,
      { EventSourceArn: queueArn, FunctionName: "app" },
      {} as any,
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.input).toEqual({
      UUID: "uuid",
      FunctionResponseTypes: [],
      ScalingConfig: {},
    });
  });

  it("reads a mapping with no response types or scaling config as empty", async () => {
    mockLambda({
      getEventSourceMapping: () => ({
        UUID: "uuid",
        EventSourceArn: queueArn,
        FunctionArn: "arn:aws:lambda:eu-west-2:123456789012:function:app",
        BatchSize: 10,
        MaximumBatchingWindowInSeconds: 0,
        State: "Enabled",
      }),
    });

    const result = await createMapping().read!({ UUID: "uuid" });

    expect(result).toMatchObject({
      FunctionResponseTypes: [],
      ScalingConfig: {},
    });
  });

  it("rejects a maximum concurrency that Lambda does not allow", () => {
    expect(
      () =>
        new LambdaEventSourceMapping("bad-mapping", {
          config: {
            EventSourceArn: queueArn,
            FunctionName: "app",
            ScalingConfig: { MaximumConcurrency: 1 },
          },
        }),
    ).toThrow(ValueValidationError);
  });

  it.each([
    { BatchSize: 0 },
    { BatchSize: 10_001 },
    { MaximumBatchingWindowInSeconds: 301 },
  ])("rejects %o, which Lambda does not allow", (config) => {
    expect(
      () =>
        new LambdaEventSourceMapping("bad-mapping", {
          config: { EventSourceArn: queueArn, FunctionName: "app", ...config },
        }),
    ).toThrow(ValueValidationError);
  });

  it("sends only the fields that changed", async () => {
    const calls = mockLambda();

    await createMapping().update!(
      { UUID: "uuid" },
      { BatchSize: 5 } as any,
      { EventSourceArn: queueArn, FunctionName: "app", BatchSize: 5 },
      {} as any,
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.input).toEqual({ UUID: "uuid", BatchSize: 5 });
  });

  it.each([undefined, 0])(
    "refuses a batch size over 10 with the window %s before calling Lambda",
    async (MaximumBatchingWindowInSeconds) => {
      const calls = mockLambda();
      const params = {
        EventSourceArn: queueArn,
        FunctionName: "app",
        BatchSize: 11,
        MaximumBatchingWindowInSeconds,
      };
      const message = "needs a MaximumBatchingWindowInSeconds of at least 1";

      await expect(createMapping().create(params)).rejects.toThrow(message);
      await expect(
        createMapping().update!(
          { UUID: "uuid" },
          { MaximumBatchingWindowInSeconds } as any,
          params,
          {} as any,
        ),
      ).rejects.toThrow(message);
      expect(calls).toEqual([]);
    },
  );

  it("accepts a batch size over 10 with a window, or for a stream", async () => {
    const calls = mockLambda({
      createEventSourceMapping: () => ({ UUID: "uuid-1" }),
    });
    const params = { FunctionName: "app", BatchSize: 100 };

    await createMapping().create({
      ...params,
      EventSourceArn: queueArn,
      MaximumBatchingWindowInSeconds: 1,
    });
    await createMapping().create({
      ...params,
      EventSourceArn: "arn:aws:kinesis:eu-west-2:123456789012:stream/orders",
    });

    expect(calls).toHaveLength(2);
  });

  it("retries an update while the mapping is in use", async () => {
    mockLambda({
      updateEventSourceMapping: () => {
        throw lambdaError(
          AwsUnavailableError,
          "UpdateEventSourceMapping",
          {
            code: "ResourceInUseException",
            message:
              "Cannot update the event source mapping because it is in use.",
          },
          { kind: "retry", code: "ResourceInUseException" },
        );
      },
    });

    await expect(
      createMapping().update!(
        { UUID: "uuid" },
        { BatchSize: 5 } as any,
        { EventSourceArn: queueArn, FunctionName: "app", BatchSize: 5 },
        {} as any,
      ),
    ).rejects.toSatisfy(ResourceOperationPendingError.is);
  });

  it("deletes a mapping that is already gone without an error", async () => {
    mockLambda({
      deleteEventSourceMapping: () => {
        throw lambdaError(
          AwsInvalidInputError,
          "DeleteEventSourceMapping",
          {
            code: "ResourceNotFoundException",
            message: "The resource you requested does not exist.",
            status: 404,
          },
          { kind: "not found", code: "ResourceNotFoundException" },
        );
      },
    });

    await expect(
      createMapping().delete({ UUID: "uuid" }, {} as any),
    ).resolves.toBeUndefined();
  });
});
