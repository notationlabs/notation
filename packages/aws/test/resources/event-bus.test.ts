import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AwsAlreadyExistsError,
  AwsNetworkError,
  AwsNotFoundError,
  AwsPreconditionError,
} from "@notation/blueprints-aws-eventbridge";
import {
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { eventBridgeClient } from "src/resources/utils/aws-clients";
import {
  DefaultEventBus,
  EventBus,
} from "src/resources/event-bridge/event-bus";

const arn = "arn:aws:events:eu-west-2:123456789012:event-bus/orders";

const bus = new EventBus("orders-bus", { config: { Name: "orders" } });
const defaultBus = new DefaultEventBus("default-bus", {
  config: { Name: "default" },
});

const methods = [
  "createEventBus",
  "describeEventBus",
  "deleteEventBus",
] as const;

type Method = (typeof methods)[number];

/**
 * Replaces the methods of the EventBridge client. A method answers with what
 * its function in `answers` returns or throws, or with `{}`. Returns the
 * calls that were made, in order.
 */
function mockClient(
  answers: Partial<Record<Method, (input: any) => unknown>> = {},
) {
  const eventBridge = eventBridgeClient();
  const calls: { method: Method; input: unknown }[] = [];
  for (const method of methods) {
    vi.spyOn(eventBridge as Record<Method, any>, method).mockImplementation(
      async (input: unknown) => {
        calls.push({ method, input });
        return answers[method] ? answers[method](input) : {};
      },
    );
  }
  return calls;
}

const notFound = () =>
  new AwsNotFoundError({
    service: "eventbridge",
    call: "DescribeEventBus",
    status: 400,
    code: "ResourceNotFoundException",
    message: "Event bus orders does not exist.",
    matched: { kind: "not found", code: "ResourceNotFoundException" },
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("EventBridge event bus", () => {
  it("creates the bus with its name", async () => {
    const calls = mockClient({
      createEventBus: () => ({ EventBusArn: arn }),
    });

    await bus.create({ Name: "orders" });

    expect(calls).toEqual([
      { method: "createEventBus", input: { Name: "orders" } },
    ]);
  });

  it("reports a create that failed before AWS answered as unknown", async () => {
    mockClient({
      createEventBus: () => {
        throw new AwsNetworkError({
          service: "eventbridge",
          call: "CreateEventBus",
          message: "CreateEventBus failed before AWS answered: socket hang up",
        });
      },
    });

    await expect(bus.create({ Name: "orders" })).rejects.toSatisfy(
      ResourceCreationUnknownError.is,
    );
  });

  it("reports a bus that already exists as ResourceAlreadyExistsError", async () => {
    mockClient({
      createEventBus: () => {
        throw new AwsAlreadyExistsError({
          service: "eventbridge",
          call: "CreateEventBus",
          status: 400,
          code: "ResourceAlreadyExistsException",
          message: "Event bus orders already exists.",
          matched: {
            kind: "already exists",
            code: "ResourceAlreadyExistsException",
            callMayHaveApplied: false,
          },
        });
      },
    });

    await expect(bus.create({ Name: "orders" })).rejects.toSatisfy(
      ResourceAlreadyExistsError.is,
    );
  });

  it("reads the bus's name and ARN", async () => {
    mockClient({
      describeEventBus: () => ({ Name: "orders", Arn: arn, Policy: "{}" }),
    });

    await expect(bus.read!({ Name: "orders" })).resolves.toEqual({
      Name: "orders",
      Arn: arn,
    });
  });

  it("reports a missing bus as not found", async () => {
    mockClient({
      describeEventBus: () => {
        throw notFound();
      },
    });

    await expect(bus.read!({ Name: "orders" })).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });

  it("deletes the bus", async () => {
    const calls = mockClient();

    await expect(bus.delete({ Name: "orders" }, {} as any)).resolves.toBe(
      undefined,
    );
    expect(calls).toEqual([
      { method: "deleteEventBus", input: { Name: "orders" } },
    ]);
  });

  it("fails the delete of a bus that has rules", async () => {
    const error = new AwsPreconditionError({
      service: "eventbridge",
      call: "DeleteEventBus",
      status: 400,
      code: "ValidationException",
      message: "EventBus can't be deleted since it has rules.",
      matched: { kind: "refused", code: "ValidationException" },
    });
    mockClient({
      deleteEventBus: () => {
        throw error;
      },
    });

    await expect(bus.delete({ Name: "orders" }, {} as any)).rejects.toBe(error);
  });
});

describe("EventBridge default event bus", () => {
  it("reads the default bus to create it, and makes no change", async () => {
    const calls = mockClient({
      describeEventBus: () => ({
        Name: "default",
        Arn: "arn:aws:events:eu-west-2:123456789012:event-bus/default",
      }),
    });

    await defaultBus.create({ Name: "default" });

    expect(calls.map(({ method }) => method)).toEqual(["describeEventBus"]);
  });

  it("never deletes the default bus", async () => {
    const calls = mockClient();

    await defaultBus.delete({ Name: "default" }, {} as any);

    expect(calls).toEqual([]);
  });
});
