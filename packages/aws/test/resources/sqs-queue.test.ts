import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AwsError,
  AwsNetworkError,
  type ErrorEntry,
} from "@notation/blueprints-aws-sqs";
import {
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  validateValues,
  ValueValidationError,
} from "@notation/resource";
import { decideDriftAction } from "@notation/reconciler";
import { sqsClient } from "src/resources/utils/aws-clients";
import { Queue } from "src/resources/sqs/queue";

const url = "https://sqs.eu-west-2.amazonaws.com/123456789012/orders";

const dlqArn = "arn:aws:sqs:eu-west-2:123456789012:orders-dlq";

const sourceArn = "arn:aws:sqs:eu-west-2:123456789012:orders";

const queue = new Queue("orders-queue");

const methods = [
  "createQueue",
  "getQueueUrl",
  "getQueueAttributes",
  "setQueueAttributes",
  "deleteQueue",
] as const;

type Method = (typeof methods)[number];

/**
 * Replaces the methods of the SQS client. A method answers with what its
 * function in `answers` returns or throws, or with `{}`. Returns the calls
 * that were made, in order.
 */
function mockClient(
  answers: Partial<Record<Method, (input: any) => unknown>> = {},
) {
  const sqs = sqsClient();
  const calls: { method: Method; input: any }[] = [];
  for (const method of methods) {
    vi.spyOn(sqs as Record<Method, any>, method).mockImplementation(
      async (input: unknown) => {
        calls.push({ method, input });
        return answers[method] ? answers[method](input) : {};
      },
    );
  }
  return calls;
}

/**
 * Makes the error that the client's method for `call` throws for an answer
 * that matched `matched`, as the client would.
 */
function awsError(
  call: string,
  details: { code: string; message: string; status?: number },
  matched?: ErrorEntry,
): AwsError {
  return new AwsError({
    service: "sqs",
    call,
    status: 400,
    ...details,
    matched,
  });
}

const queueDoesNotExist = (call: string) =>
  awsError(
    call,
    {
      code: "QueueDoesNotExist",
      message: "The specified queue does not exist.",
    },
    { kind: "not found", code: "QueueDoesNotExist" },
  );

/** Answers the calls of a create of a queue that does not exist yet. */
const createAnswers = {
  getQueueUrl: () => {
    throw queueDoesNotExist("GetQueueUrl");
  },
  createQueue: () => ({ QueueUrl: url }),
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SQS queue", () => {
  it("creates the queue with its attributes as strings", async () => {
    const calls = mockClient(createAnswers);

    const key = await queue.create({
      QueueName: "orders",
      VisibilityTimeout: 60,
      FifoQueue: false,
    });

    expect(key).toEqual({ QueueUrl: url });
    expect(calls[1]!.input).toEqual({
      QueueName: "orders",
      Attributes: { VisibilityTimeout: "60" },
    });
  });

  it("creates the redrive policy as JSON and the FIFO attributes as strings", async () => {
    const calls = mockClient(createAnswers);

    await queue.create({
      QueueName: "orders.fifo",
      FifoQueue: true,
      ContentBasedDeduplication: true,
      DeduplicationScope: "messageGroup",
      MaximumMessageSize: 2_048,
      RedrivePolicy: { deadLetterTargetArn: dlqArn, maxReceiveCount: 3 },
    });

    expect(calls[1]!.input.Attributes).toEqual({
      FifoQueue: "true",
      ContentBasedDeduplication: "true",
      DeduplicationScope: "messageGroup",
      MaximumMessageSize: "2048",
      RedrivePolicy: JSON.stringify({
        deadLetterTargetArn: dlqArn,
        maxReceiveCount: 3,
      }),
    });
  });

  it("creates the queue without the empty redrive policies", async () => {
    const calls = mockClient(createAnswers);

    await queue.create({
      QueueName: "orders",
      VisibilityTimeout: 60,
      RedrivePolicy: "",
      RedriveAllowPolicy: "",
    });

    expect(calls[1]!.input.Attributes).toEqual({ VisibilityTimeout: "60" });
  });

  it("creates the redrive allow policy as JSON", async () => {
    const calls = mockClient(createAnswers);

    await queue.create({
      QueueName: "orders-dlq",
      RedriveAllowPolicy: {
        redrivePermission: "byQueue",
        sourceQueueArns: [sourceArn],
      },
    });

    expect(calls[1]!.input.Attributes).toEqual({
      RedriveAllowPolicy: JSON.stringify({
        redrivePermission: "byQueue",
        sourceQueueArns: [sourceArn],
      }),
    });
  });

  it("reports a queue that exists already as ResourceAlreadyExistsError", async () => {
    const calls = mockClient({ getQueueUrl: () => ({ QueueUrl: url }) });

    const created = queue.create({ QueueName: "orders" });
    await expect(created).rejects.toThrow(
      "An SQS queue named orders already exists",
    );
    await expect(created).rejects.toSatisfy(ResourceAlreadyExistsError.is);
    expect(calls.map(({ method }) => method)).toEqual(["getQueueUrl"]);
  });

  it("reports a queue whose attributes differ from an existing one as ResourceAlreadyExistsError", async () => {
    mockClient({
      ...createAnswers,
      createQueue: () => {
        throw awsError(
          "CreateQueue",
          {
            code: "QueueNameExists",
            message:
              "A queue already exists with the same name and a different value for attribute VisibilityTimeout",
          },
          {
            kind: "already exists",
            code: "QueueNameExists",
            callMayHaveApplied: false,
          },
        );
      },
    });

    await expect(queue.create({ QueueName: "orders" })).rejects.toSatisfy(
      ResourceAlreadyExistsError.is,
    );
  });

  it("waits to reuse the name of a recently deleted queue", async () => {
    mockClient({
      ...createAnswers,
      createQueue: () => {
        throw awsError(
          "CreateQueue",
          {
            code: "QueueDeletedRecently",
            message:
              "You must wait 60 seconds after deleting a queue before you can create another with the same name.",
          },
          {
            kind: "retry",
            code: "QueueDeletedRecently",
            callMayHaveApplied: false,
          },
        );
      },
    });

    const created = queue.create({ QueueName: "orders" });
    await expect(created).rejects.toSatisfy(ResourceOperationPendingError.is);
    await expect(created).rejects.toThrow(
      "Waiting to reuse the name of a recently deleted queue",
    );
  });

  it("reports a create that AWS didn't answer as of unknown outcome", async () => {
    mockClient({
      ...createAnswers,
      createQueue: () => {
        throw new AwsNetworkError({
          service: "sqs",
          call: "CreateQueue",
          message: "socket hang up",
        });
      },
    });

    await expect(queue.create({ QueueName: "orders" })).rejects.toSatisfy(
      ResourceCreationUnknownError.is,
    );
  });

  it("fails a create when the queue's name can't be looked up", async () => {
    const error = awsError(
      "GetQueueUrl",
      {
        code: "QueueDoesNotExist",
        message:
          "The specified queue does not exist or you do not have access to it.",
      },
      { kind: "permission", code: "QueueDoesNotExist" },
    );
    const calls = mockClient({
      getQueueUrl: () => {
        throw error;
      },
    });

    const created = queue.create({ QueueName: "orders" });
    await expect(created).rejects.toThrow(
      /orders.*AWS region.*sqs:GetQueueUrl/,
    );
    await expect(created).rejects.toMatchObject({ cause: error });
    expect(calls.map(({ method }) => method)).toEqual(["getQueueUrl"]);
  });

  it("refuses a standard queue whose name ends in .fifo before any call", async () => {
    const calls = mockClient(createAnswers);

    await expect(queue.create({ QueueName: "orders.fifo" })).rejects.toThrow(
      "The SQS queue name \"orders.fifo\" ends in .fifo, which only a FIFO queue's name can. Set FifoQueue to true, or give the queue a name that doesn't end in .fifo.",
    );
    expect(calls).toEqual([]);
  });

  it("refuses a FIFO queue whose name doesn't end in .fifo before any call", async () => {
    const calls = mockClient(createAnswers);

    await expect(
      queue.create({ QueueName: "orders", FifoQueue: true }),
    ).rejects.toThrow(
      "The SQS queue name \"orders\" doesn't end in .fifo, which a FIFO queue's name must.",
    );
    expect(calls).toEqual([]);
  });

  it("refuses ContentBasedDeduplication on a standard queue before any call", async () => {
    const calls = mockClient(createAnswers);

    await expect(
      queue.create({ QueueName: "orders", ContentBasedDeduplication: false }),
    ).rejects.toThrow(
      "ContentBasedDeduplication applies only to a FIFO queue. Set FifoQueue to true, or leave ContentBasedDeduplication out.",
    );
    expect(calls).toEqual([]);
  });

  it("refuses ContentBasedDeduplication on a standard queue in an update", async () => {
    const calls = mockClient();

    await expect(
      queue.update!(
        { QueueUrl: url },
        { ContentBasedDeduplication: true } as any,
        { QueueName: "orders", ContentBasedDeduplication: true },
        {} as any,
      ),
    ).rejects.toThrow(
      "ContentBasedDeduplication applies only to a FIFO queue.",
    );
    expect(calls).toEqual([]);
  });

  // SQS's own messages for these say what to change, so they reach the user
  // unchanged.
  it.each([
    {
      case: "FifoThroughputLimit perMessageGroupId without DeduplicationScope messageGroup",
      params: {
        QueueName: "orders.fifo",
        FifoQueue: true,
        FifoThroughputLimit: "perMessageGroupId",
      },
      code: "InvalidAttributeValue",
      message:
        "Invalid value for the parameter FifoThroughputLimit. Reason: To set FifoThroughputLimit to perMessageGroupId, the DeduplicationScope must be messageGroup.",
    },
    {
      case: "DeduplicationScope on a standard queue",
      params: { QueueName: "orders", DeduplicationScope: "queue" },
      code: "InvalidAttributeName",
      message:
        "You can specify the DeduplicationScope only when FifoQueue is set to true.",
    },
    {
      case: "FifoThroughputLimit on a standard queue",
      params: { QueueName: "orders", FifoThroughputLimit: "perQueue" },
      code: "InvalidAttributeName",
      message:
        "You can specify the FifoThroughputLimit only when FifoQueue is set to true.",
    },
    {
      case: "a dead-letter queue of the other type",
      params: {
        QueueName: "orders",
        RedrivePolicy: {
          deadLetterTargetArn: `${dlqArn}.fifo`,
          maxReceiveCount: 3,
        },
      },
      code: "InvalidParameterValue",
      message:
        "Value {redrive_policy} for parameter RedrivePolicy is invalid. Reason: Dead-letter queue must be same type of queue as the source..",
    },
  ] as const)(
    "passes on SQS's refusal of $case",
    async ({ params, code, message }) => {
      const error = awsError(
        "CreateQueue",
        { code, message },
        { kind: "invalid input", code },
      );
      mockClient({
        ...createAnswers,
        createQueue: () => {
          throw error;
        },
      });

      await expect(queue.create(params as any)).rejects.toBe(error);
    },
  );

  it("passes on SQS's refusal of a DeduplicationScope that FifoThroughputLimit needs", async () => {
    const error = awsError(
      "SetQueueAttributes",
      {
        code: "InvalidAttributeValue",
        message:
          "Invalid value for the parameter FifoThroughputLimit. Reason: To set FifoThroughputLimit to perMessageGroupId, the DeduplicationScope must be messageGroup.",
      },
      { kind: "invalid input", code: "InvalidAttributeValue" },
    );
    mockClient({
      setQueueAttributes: () => {
        throw error;
      },
    });

    await expect(
      queue.update!(
        { QueueUrl: `${url}.fifo` },
        { DeduplicationScope: "queue" } as any,
        {
          QueueName: "orders.fifo",
          FifoQueue: true,
          DeduplicationScope: "queue",
          FifoThroughputLimit: "perMessageGroupId",
        },
        {} as any,
      ),
    ).rejects.toBe(error);
  });

  it("finds the URL of the queue that has the name", async () => {
    const calls = mockClient({ getQueueUrl: () => ({ QueueUrl: url }) });

    await expect(queue.find!({ QueueName: "orders" })).resolves.toEqual({
      QueueUrl: url,
    });
    expect(calls).toEqual([
      { method: "getQueueUrl", input: { QueueName: "orders" } },
    ]);
  });

  it("reports a missing queue as not found by find", async () => {
    mockClient(createAnswers);

    await expect(queue.find!({ QueueName: "orders" })).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });

  it("reads the attributes as numbers", async () => {
    mockClient({
      getQueueAttributes: () => ({
        Attributes: {
          QueueArn: "arn:aws:sqs:eu-west-2:123456789012:orders",
          VisibilityTimeout: "30",
          MessageRetentionPeriod: "345600",
          DelaySeconds: "0",
          ReceiveMessageWaitTimeSeconds: "0",
          MaximumMessageSize: "1048576",
        },
      }),
    });

    const result = await queue.read!({ QueueUrl: url });

    expect(() =>
      validateValues(queue, queue.toResult(result), "read"),
    ).not.toThrow();
    expect(result).toEqual({
      QueueUrl: url,
      QueueArn: "arn:aws:sqs:eu-west-2:123456789012:orders",
      QueueName: "orders",
      FifoQueue: false,
      VisibilityTimeout: 30,
      MessageRetentionPeriod: 345600,
      DelaySeconds: 0,
      ReceiveMessageWaitTimeSeconds: 0,
      MaximumMessageSize: 1048576,
      RedrivePolicy: "",
      RedriveAllowPolicy: "",
      ContentBasedDeduplication: undefined,
      DeduplicationScope: undefined,
      FifoThroughputLimit: undefined,
    });
  });

  it("allows longer for a retention update than for a timeout update", () => {
    const check = (readAt: number) =>
      decideDriftAction({
        resource: queue,
        params: { VisibilityTimeout: 45, MessageRetentionPeriod: 600 },
        recentUpdates: {
          VisibilityTimeout: { previous: 30, at: 0 },
          MessageRetentionPeriod: { previous: 300, at: 0 },
        },
        driftRead: {
          kind: "present",
          output: { VisibilityTimeout: 30, MessageRetentionPeriod: 300 },
          invalidFields: [],
          readAt,
        },
      });
    expect(check(23_000)).toEqual({
      decision: "noop",
      ignoredDrift: ["VisibilityTimeout", "MessageRetentionPeriod"],
    });
    expect(check(60_000)).toMatchObject({
      decision: "drift-update",
      ignoredDrift: ["MessageRetentionPeriod"],
      patch: { VisibilityTimeout: 45 },
    });
    expect(check(900_000)).not.toHaveProperty("ignoredDrift");
  });

  it("finds drift when the dead-letter queue was removed outside Notation", async () => {
    const withDlq = new Queue("orders-with-dlq", {
      config: {
        RedrivePolicy: { deadLetterTargetArn: dlqArn, maxReceiveCount: 3 },
      },
    });
    mockClient({
      getQueueAttributes: () => ({
        Attributes: {
          QueueArn: "arn:aws:sqs:eu-west-2:123456789012:orders",
          VisibilityTimeout: "30",
          MessageRetentionPeriod: "345600",
          DelaySeconds: "0",
          ReceiveMessageWaitTimeSeconds: "0",
          MaximumMessageSize: "1048576",
        },
      }),
    });

    const output = await withDlq.read!({ QueueUrl: url }, {} as any);
    const action = decideDriftAction({
      resource: withDlq,
      params: await withDlq.getParams(),
      driftRead: { kind: "present", output: output as any, invalidFields: [] },
    });

    expect(action).toMatchObject({
      decision: "drift-update",
      patch: {
        RedrivePolicy: { deadLetterTargetArn: dlqArn, maxReceiveCount: 3 },
      },
    });
  });

  it("reads the redrive policy and the FIFO attributes", async () => {
    mockClient({
      getQueueAttributes: () => ({
        Attributes: {
          QueueArn: "arn:aws:sqs:eu-west-2:123456789012:orders.fifo",
          FifoQueue: "true",
          VisibilityTimeout: "30",
          MessageRetentionPeriod: "345600",
          DelaySeconds: "0",
          ReceiveMessageWaitTimeSeconds: "0",
          MaximumMessageSize: "1048576",
          RedrivePolicy: `{"deadLetterTargetArn":"${dlqArn}","maxReceiveCount":3}`,
          ContentBasedDeduplication: "false",
          DeduplicationScope: "queue",
          FifoThroughputLimit: "perQueue",
        },
      }),
    });

    const result = await queue.read!({ QueueUrl: url });

    expect(() =>
      validateValues(queue, queue.toResult(result), "read"),
    ).not.toThrow();
    expect(result).toMatchObject({
      FifoQueue: true,
      RedrivePolicy: { deadLetterTargetArn: dlqArn, maxReceiveCount: 3 },
      ContentBasedDeduplication: false,
      DeduplicationScope: "queue",
      FifoThroughputLimit: "perQueue",
    });
  });

  it("reads the redrive allow policy", async () => {
    const attributes = {
      QueueArn: dlqArn,
      VisibilityTimeout: "30",
      MessageRetentionPeriod: "345600",
      DelaySeconds: "0",
      ReceiveMessageWaitTimeSeconds: "0",
      MaximumMessageSize: "1048576",
    };
    mockClient({
      getQueueAttributes: () => ({
        Attributes: {
          ...attributes,
          RedriveAllowPolicy: `{"redrivePermission":"byQueue","sourceQueueArns":["${sourceArn}"]}`,
        },
      }),
    });

    const byQueue = await queue.read!({ QueueUrl: url });

    expect(() =>
      validateValues(queue, queue.toResult(byQueue), "read"),
    ).not.toThrow();
    expect(byQueue).toMatchObject({
      RedriveAllowPolicy: {
        redrivePermission: "byQueue",
        sourceQueueArns: [sourceArn],
      },
    });

    vi.restoreAllMocks();
    mockClient({
      getQueueAttributes: () => ({
        Attributes: {
          ...attributes,
          RedriveAllowPolicy: `{"redrivePermission":"denyAll"}`,
        },
      }),
    });

    const denyAll = await queue.read!({ QueueUrl: url });

    expect(denyAll).toMatchObject({
      RedriveAllowPolicy: { redrivePermission: "denyAll" },
    });
  });

  it("rejects a visibility timeout that SQS does not allow", () => {
    expect(
      () =>
        new Queue("bad-queue", {
          config: { VisibilityTimeout: 50_000 },
        }),
    ).toThrow(ValueValidationError);
  });

  it("resets a removed attribute to the API's default", async () => {
    const calls = mockClient();

    await queue.update!(
      { QueueUrl: url },
      { VisibilityTimeout: undefined, DelaySeconds: 5 } as any,
      { QueueName: "orders", DelaySeconds: 5 },
      {} as any,
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.input).toEqual({
      QueueUrl: url,
      Attributes: { VisibilityTimeout: "30", DelaySeconds: "5" },
    });
  });

  it("removes removed redrive policies, and resets the FIFO attributes of a FIFO queue", async () => {
    const calls = mockClient();

    await queue.update!(
      { QueueUrl: url },
      {
        RedrivePolicy: undefined,
        RedriveAllowPolicy: undefined,
        MaximumMessageSize: undefined,
        ContentBasedDeduplication: undefined,
        DeduplicationScope: undefined,
        FifoThroughputLimit: undefined,
      } as any,
      { QueueName: "orders.fifo", FifoQueue: true },
      {} as any,
    );

    expect(calls[0]!.input.Attributes).toEqual({
      RedrivePolicy: "",
      RedriveAllowPolicy: "",
      MaximumMessageSize: "1048576",
      ContentBasedDeduplication: "false",
      DeduplicationScope: "queue",
      FifoThroughputLimit: "perQueue",
    });
  });

  it("leaves the FIFO attributes out of the update of a standard queue", async () => {
    const calls = mockClient();
    const fifoAttributes = {
      ContentBasedDeduplication: undefined,
      DeduplicationScope: undefined,
      FifoThroughputLimit: undefined,
    };
    const update = (patch: object) =>
      queue.update!(
        { QueueUrl: url },
        patch as any,
        { QueueName: "orders" },
        {} as any,
      );

    await update({ DelaySeconds: undefined, ...fifoAttributes });
    await update(fifoAttributes);

    expect(calls.map(({ input }) => input.Attributes)).toEqual([
      { DelaySeconds: "0" },
    ]);
  });

  it("rejects a maxReceiveCount that SQS does not allow", () => {
    expect(
      () =>
        new Queue("bad-queue", {
          config: {
            RedrivePolicy: { deadLetterTargetArn: dlqArn, maxReceiveCount: 0 },
          },
        }),
    ).toThrow(ValueValidationError);
  });

  it("rejects a byQueue redrive allow policy without source queues", () => {
    expect(
      () =>
        new Queue("bad-queue", {
          config: {
            RedriveAllowPolicy: {
              redrivePermission: "byQueue",
              sourceQueueArns: [],
            },
          },
        }),
    ).toThrow(ValueValidationError);
  });

  it("makes no call for an update without attributes", async () => {
    const calls = mockClient();

    await queue.update!(
      { QueueUrl: url },
      {} as any,
      { QueueName: "orders" },
      {} as any,
    );

    expect(calls).toEqual([]);
  });

  it("reports a missing queue as not found", async () => {
    mockClient({
      getQueueAttributes: () => {
        throw queueDoesNotExist("GetQueueAttributes");
      },
    });

    await expect(queue.read!({ QueueUrl: url })).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });

  it("retries a read that SQS throttled", async () => {
    mockClient({
      getQueueAttributes: () => {
        throw awsError(
          "GetQueueAttributes",
          { code: "RequestThrottled", message: "Rate exceeded", status: 403 },
          { kind: "retry", code: "RequestThrottled" },
        );
      },
    });

    await expect(queue.read!({ QueueUrl: url })).rejects.toSatisfy(
      ResourceOperationPendingError.is,
    );
  });

  it("deletes a queue that is gone without an error", async () => {
    mockClient({
      deleteQueue: () => {
        throw queueDoesNotExist("DeleteQueue");
      },
    });

    await expect(
      queue.delete({ QueueUrl: url }, {} as any),
    ).resolves.toBeUndefined();
  });

  it("does not treat a not-found error of another call as a deleted queue", async () => {
    const error = queueDoesNotExist("GetQueueAttributes");
    mockClient({
      deleteQueue: () => {
        throw error;
      },
    });

    await expect(queue.delete({ QueueUrl: url }, {} as any)).rejects.toBe(
      error,
    );
  });
});
