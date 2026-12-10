import { beforeEach, expect, test, vi } from "vitest";
import {
  AwsError,
  AwsNetworkError,
  AwsNotFoundError,
  AwsUnavailableError,
  type ErrorEntry,
} from "@notation/blueprints-aws-eventbridge";
import { eventBridgeClient } from "src/resources/utils/aws-clients";
import {
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  validateValues,
} from "@notation/resource";
import { EventBridgeRule } from "src/resources/event-bridge/rule";
import { EventBus } from "src/resources/event-bridge/event-bus";

const methods = [
  "describeRule",
  "putRule",
  "deleteRule",
  "listTargetsByRule",
  "putTargets",
  "removeTargets",
] as const;

type Method = (typeof methods)[number];

type Answers = Partial<Record<Method, (input: any) => unknown>>;

let calls: { method: Method; input: any }[] = [];

/**
 * Replaces the methods of the EventBridge client. A method answers with what
 * its function in `answers` returns or throws, or with `{}`. The calls that
 * were made are in `calls`, in order.
 */
function mockClient(answers: Answers = {}) {
  const eventBridge = eventBridgeClient();
  for (const method of methods) {
    vi.spyOn(eventBridge as Record<Method, any>, method).mockImplementation(
      async (input: unknown) => {
        calls.push({ method, input });
        return answers[method] ? answers[method](input) : {};
      },
    );
  }
}

const calledMethods = () => calls.map(({ method }) => method);

/**
 * Makes the error that the client's method for `call` throws, as the client
 * would.
 */
function awsError(
  Class: typeof AwsError,
  call: string,
  details: { code: string; message: string },
  matched?: ErrorEntry,
): AwsError {
  return new Class({
    service: "eventbridge",
    call,
    status: 400,
    ...details,
    matched,
  });
}

const ruleNotFound = (call: string) =>
  awsError(
    AwsNotFoundError,
    call,
    {
      code: "ResourceNotFoundException",
      message: "Rule daily does not exist on EventBus default.",
    },
    { kind: "not found", code: "ResourceNotFoundException" },
  );

const rule = new EventBridgeRule("rule", {
  config: {
    EventBusName: "default",
    Targets: [{ Id: "fn", Arn: "arn:fn" }],
  },
  dependencies: { lambda: { outputRef() {} } as any },
});

const key = { Name: "daily", EventBusName: "default" };

/** Answers the calls that create makes before PutTargets, for a rule that does not exist yet. */
const createAnswers: Answers = {
  describeRule: () => {
    throw ruleNotFound("DescribeRule");
  },
  putRule: () => ({ RuleArn: "arn:rule" }),
};

const listed = (ids: string[]) => () => ({
  Targets: ids.map((Id) => ({ Id, Arn: `arn:${Id}` })),
});

const failedEntries = (ErrorCode: string) => () => ({
  FailedEntryCount: 1,
  FailedEntries: [
    {
      TargetId: "bad-fn",
      ErrorCode,
      ErrorMessage: "Target bad-fn could not be changed",
    },
  ],
});

const noFailedEntries = () => ({ FailedEntryCount: 0, FailedEntries: [] });

const failureMessage =
  /bad-fn: ValidationException - Target bad-fn could not be changed/;

beforeEach(() => {
  vi.restoreAllMocks();
  calls = [];
});

test("a rule blocks the delete of a custom bus, and of no other type", () => {
  expect(EventBridgeRule.blocksDeleteOf).toEqual([EventBus.type]);
  expect(EventBus.blocksDeleteOf).toEqual([]);
});

test("update removes targets that are no longer configured", async () => {
  mockClient({ listTargetsByRule: listed(["old-fn", "kept-fn"]) });
  const params = {
    ...key,
    ScheduleExpression: "rate(1 day)",
    Targets: [
      { Id: "kept-fn", Arn: "arn:kept-fn" },
      { Id: "new-fn", Arn: "arn:new-fn" },
    ],
  };

  await rule.update!(key, params, params, {} as any);

  expect(calls).toEqual([
    {
      method: "putRule",
      input: {
        Name: "daily",
        EventBusName: "default",
        ScheduleExpression: "rate(1 day)",
      },
    },
    {
      method: "listTargetsByRule",
      input: { Rule: "daily", EventBusName: "default" },
    },
    {
      method: "removeTargets",
      input: { Rule: "daily", EventBusName: "default", Ids: ["old-fn"] },
    },
    {
      method: "putTargets",
      input: {
        Rule: "daily",
        EventBusName: "default",
        Targets: params.Targets,
      },
    },
  ]);
});

test("update does not remove targets when none are stale", async () => {
  mockClient({ listTargetsByRule: listed(["fn"]) });
  const params = { ...key, Targets: [{ Id: "fn", Arn: "arn:fn-v2" }] };

  await rule.update!(key, params, params, {} as any);

  expect(calledMethods()).toEqual([
    "putRule",
    "listTargetsByRule",
    "putTargets",
  ]);
});

test("the rule's targets are listed page by page", async () => {
  mockClient({
    listTargetsByRule: ({ NextToken }) =>
      NextToken
        ? { Targets: [{ Id: "second", Arn: "arn:second" }] }
        : { Targets: [{ Id: "first", Arn: "arn:first" }], NextToken: "page-2" },
    describeRule: () => ({ Name: "daily", Arn: "arn:rule" }),
  });

  const result = await rule.read!(key);

  expect(result).toMatchObject({
    Targets: [{ Id: "first" }, { Id: "second" }],
  });
  expect(
    calls
      .filter(({ method }) => method === "listTargetsByRule")
      .map(({ input }) => input.NextToken),
  ).toEqual([undefined, "page-2"]);
});

test("read reports the rule's current targets", async () => {
  mockClient({
    listTargetsByRule: listed(["fn"]),
    describeRule: () => ({ Name: "daily", Arn: "arn:rule" }),
  });

  const result = await rule.read!(key);

  expect(result).toMatchObject({ Targets: [{ Id: "fn", Arn: "arn:fn" }] });
  expect(() =>
    validateValues(rule, rule.toResult(result), "read"),
  ).not.toThrow();
});

test("read reports a missing rule as not found", async () => {
  mockClient({
    describeRule: () => {
      throw ruleNotFound("DescribeRule");
    },
    listTargetsByRule: () => {
      throw ruleNotFound("ListTargetsByRule");
    },
  });

  await expect(rule.read!(key)).rejects.toSatisfy(ResourceNotFoundError.is);
});

test("read reports a throttled call as pending", async () => {
  mockClient({
    describeRule: () => {
      throw awsError(
        AwsUnavailableError,
        "DescribeRule",
        { code: "ThrottlingException", message: "Rate exceeded" },
        { kind: "retry", code: "ThrottlingException" },
      );
    },
    listTargetsByRule: listed([]),
  });

  await expect(rule.read!(key)).rejects.toSatisfy(
    ResourceOperationPendingError.is,
  );
});

test("create fails, and deletes the rule, when a target could not be put", async () => {
  mockClient({
    ...createAnswers,
    putTargets: failedEntries("ValidationException"),
    listTargetsByRule: listed([]),
  });
  const params = { ...key, Targets: [{ Id: "bad-fn", Arn: "arn:bad-fn" }] };

  await expect(rule.create!(params)).rejects.toThrow(failureMessage);
  expect(calledMethods()).toEqual([
    "describeRule",
    "putRule",
    "putTargets",
    "listTargetsByRule",
    "deleteRule",
  ]);
});

test("create deletes the rule and reports a concurrently modified target as pending, so that deploy tries the create again", async () => {
  mockClient({
    ...createAnswers,
    putTargets: failedEntries("ConcurrentModificationException"),
    listTargetsByRule: listed([]),
  });
  const params = { ...key, Targets: [{ Id: "bad-fn", Arn: "arn:bad-fn" }] };

  await expect(rule.create!(params)).rejects.toSatisfy(
    ResourceOperationPendingError.is,
  );
  expect(calledMethods()).toContain("deleteRule");
});

test("create leaves the targets out of PutRule", async () => {
  mockClient({ ...createAnswers, putTargets: noFailedEntries });
  const params = { ...key, Targets: [{ Id: "fn", Arn: "arn:fn" }] };

  await rule.create!(params);

  expect(calls.find(({ method }) => method === "putRule")!.input).toEqual(key);
});

test("create refuses a rule that exists, without changing it", async () => {
  mockClient({ describeRule: () => ({ Name: "daily", Arn: "arn:rule" }) });
  const params = { ...key, Targets: [{ Id: "fn", Arn: "arn:fn" }] };

  await expect(rule.create!(params)).rejects.toSatisfy(
    ResourceAlreadyExistsError.is,
  );
  expect(calledMethods()).toEqual(["describeRule"]);
});

test("create reports a PutRule that failed before AWS answered as unknown", async () => {
  mockClient({
    ...createAnswers,
    putRule: () => {
      throw new AwsNetworkError({
        service: "eventbridge",
        call: "PutRule",
        message: "PutRule failed before AWS answered: socket hang up",
      });
    },
  });
  const params = { ...key, Targets: [{ Id: "fn", Arn: "arn:fn" }] };

  await expect(rule.create!(params)).rejects.toSatisfy(
    ResourceCreationUnknownError.is,
  );
});

test("create deletes the rule, removing the targets that were put, when another target could not be put", async () => {
  mockClient({
    ...createAnswers,
    putTargets: failedEntries("ValidationException"),
    listTargetsByRule: listed(["fn"]),
    removeTargets: noFailedEntries,
  });
  const params = {
    ...key,
    Targets: [
      { Id: "fn", Arn: "arn:fn" },
      { Id: "bad-fn", Arn: "arn:bad-fn" },
    ],
  };

  await expect(rule.create!(params)).rejects.toThrow(/the rule was deleted/);
  expect(calledMethods()).toEqual([
    "describeRule",
    "putRule",
    "putTargets",
    "listTargetsByRule",
    "removeTargets",
    "deleteRule",
  ]);
});

test("create reports an unknown outcome, naming both failures, when the rule could not be deleted after its targets failed", async () => {
  mockClient({
    ...createAnswers,
    putTargets: () => {
      throw new Error("access denied to the target");
    },
    listTargetsByRule: listed([]),
    deleteRule: () => {
      throw new Error("access denied to the rule");
    },
  });

  const created = rule.create!({
    ...key,
    Targets: [{ Id: "fn", Arn: "arn:fn" }],
  });
  await expect(created).rejects.toThrow(
    /access denied to the target.*could not be deleted: access denied to the rule/,
  );
  await expect(created).rejects.toSatisfy(ResourceCreationUnknownError.is);
});

test("update fails when a stale target could not be removed", async () => {
  mockClient({
    listTargetsByRule: listed(["bad-fn"]),
    removeTargets: failedEntries("ValidationException"),
  });
  const params = { ...key, Targets: [{ Id: "fn", Arn: "arn:fn" }] };

  await expect(rule.update!(key, params, params, {} as any)).rejects.toThrow(
    failureMessage,
  );
  expect(calledMethods()).not.toContain("putTargets");
});

test("update fails when a target could not be put", async () => {
  mockClient({
    listTargetsByRule: listed(["fn"]),
    putTargets: failedEntries("ValidationException"),
  });
  const params = { ...key, Targets: [{ Id: "bad-fn", Arn: "arn:bad-fn" }] };

  await expect(rule.update!(key, params, params, {} as any)).rejects.toThrow(
    failureMessage,
  );
});

test("update reports a concurrently modified target as pending", async () => {
  mockClient({
    listTargetsByRule: listed(["fn"]),
    putTargets: failedEntries("ConcurrentModificationException"),
  });
  const params = { ...key, Targets: [{ Id: "bad-fn", Arn: "arn:bad-fn" }] };

  await expect(rule.update!(key, params, params, {} as any)).rejects.toSatisfy(
    ResourceOperationPendingError.is,
  );
});

test("delete fails and keeps the rule when a target could not be removed", async () => {
  mockClient({
    listTargetsByRule: listed(["bad-fn"]),
    removeTargets: failedEntries("ValidationException"),
  });

  await expect(rule.delete!(key, {} as any)).rejects.toThrow(failureMessage);
  expect(calledMethods()).not.toContain("deleteRule");
});

test("delete removes the targets, then deletes the rule", async () => {
  mockClient({
    listTargetsByRule: listed(["fn"]),
    removeTargets: noFailedEntries,
  });

  await rule.delete!(key, {} as any);

  expect(calls.slice(1)).toEqual([
    {
      method: "removeTargets",
      input: { Rule: "daily", EventBusName: "default", Ids: ["fn"] },
    },
    { method: "deleteRule", input: key },
  ]);
});

test("delete succeeds when the rule is already gone", async () => {
  mockClient({
    listTargetsByRule: () => {
      throw ruleNotFound("ListTargetsByRule");
    },
  });

  await expect(rule.delete!(key, {} as any)).resolves.toBeUndefined();
  expect(calledMethods()).toEqual(["listTargetsByRule"]);
});

test("create succeeds when no targets failed", async () => {
  mockClient({ ...createAnswers, putTargets: noFailedEntries });
  const params = { ...key, Targets: [{ Id: "fn", Arn: "arn:fn" }] };

  await expect(rule.create!(params)).resolves.toBeUndefined();
});

test("read returns the event pattern in compact form", async () => {
  mockClient({
    listTargetsByRule: listed([]),
    describeRule: () => ({
      Name: "orders",
      Arn: "arn:rule",
      State: "DISABLED",
      EventPattern: '{\n  "source": ["shop"]\n}',
    }),
  });

  const result = await rule.read!(key);

  expect(result).toMatchObject({
    EventPattern: '{"source":["shop"]}',
    State: "DISABLED",
  });
});

test("a pattern in config is sent in compact form", async () => {
  const pretty = new EventBridgeRule("pretty", {
    config: {
      ...key,
      EventPattern: '{\n  "source": ["shop"]\n}',
      Targets: [{ Id: "fn", Arn: "arn:fn" }],
    },
    dependencies: { lambda: { outputRef() {} } as any },
  });

  expect((await pretty.getParams()).EventPattern).toBe('{"source":["shop"]}');
});

test("update sends the rule's state and event pattern to PutRule", async () => {
  mockClient({
    listTargetsByRule: listed(["fn"]),
    putTargets: noFailedEntries,
  });
  const params = {
    Name: "orders",
    EventBusName: "orders-bus",
    EventPattern: '{"source":["shop"]}',
    State: "DISABLED" as const,
    Targets: [{ Id: "fn", Arn: "arn:fn" }],
  };
  const busKey = { Name: "orders", EventBusName: "orders-bus" };

  await rule.update!(busKey, params, params, {} as any);

  expect(calls[0]!.input).toEqual({
    Name: "orders",
    EventBusName: "orders-bus",
    EventPattern: '{"source":["shop"]}',
    State: "DISABLED",
  });
});
