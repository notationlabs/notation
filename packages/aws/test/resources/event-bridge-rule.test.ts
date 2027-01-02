import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  AwsError,
  AwsNetworkError,
  AwsNotFoundError,
  AwsUnavailableError,
  type ErrorEntry,
} from "@notation/blueprints-aws-eventbridge";
import { decideDriftAction } from "@notation/reconciler";
import { eventBridgeClient } from "src/resources/utils/aws-clients";
import {
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  UNKNOWN_AFTER_APPLY,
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
const inputOf = (name: Method) =>
  calls.find(({ method }) => method === name)!.input;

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
    { method: "describeRule", input: key },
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
    "describeRule",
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

  expect(inputOf("putRule")).toEqual({
    Name: "orders",
    EventBusName: "orders-bus",
    EventPattern: '{"source":["shop"]}',
    State: "DISABLED",
  });
});

describe("settings that someone else has made", () => {
  const live = {
    Name: "daily",
    EventPattern: '{"source":["shop"]}',
    ScheduleExpression: "rate(1 day)",
    Description: "Made in the console",
    RoleArn: "arn:role",
  };
  const params = {
    ...key,
    EventPattern: '{"source":["orders"]}',
    Targets: [{ Id: "fn", Arn: "arn:fn" }],
  };
  const answers: Answers = {
    describeRule: () => live,
    listTargetsByRule: listed(["fn"]),
    putTargets: noFailedEntries,
  };

  test("an update sends them back", async () => {
    mockClient(answers);
    const patch = { EventPattern: params.EventPattern } as any;
    await rule.update!(key, patch, params, {} as any);
    expect(inputOf("putRule")).toEqual({
      ...key,
      EventPattern: params.EventPattern,
      ScheduleExpression: "rate(1 day)",
      Description: "Made in the console",
      RoleArn: "arn:role",
    });
  });

  test("an update removes a schedule that the last deploy had", async () => {
    mockClient(answers);
    const patch = { ScheduleExpression: undefined } as any;
    await rule.update!(key, patch, params, {} as any);
    expect(inputOf("putRule").ScheduleExpression).toBeUndefined();
  });

  test("an update fails when the rule is missing", async () => {
    mockClient({
      ...answers,
      describeRule: () => {
        throw ruleNotFound("DescribeRule");
      },
    });
    await expect(
      rule.update!(key, params, params, {} as any),
    ).rejects.toSatisfy(ResourceNotFoundError.is);
    expect(calledMethods()).toEqual(["describeRule"]);
  });
});

type RuleConfig = ConstructorParameters<typeof EventBridgeRule>[1]["config"];

const pattern = '{"source":["shop"]}';

const declare = (config: Partial<RuleConfig>) =>
  new EventBridgeRule("declared", {
    config: {
      ...key,
      EventPattern: pattern,
      Targets: [{ Id: "fn", Arn: "arn:fn" }],
      ...config,
    } as RuleConfig,
    dependencies: { lambda: { outputRef() {} } as any },
  });

const declareTarget = (fields: object) =>
  declare({ Targets: [{ Id: "fn", Arn: "arn:fn", ...fields }] });

describe("drift", () => {
  /**
   * Decides what deploy does to a rule that is already deployed with
   * `config`, when EventBridge returns `rule` and `Targets`.
   */
  async function driftOf(
    config: Partial<RuleConfig>,
    aws: { rule?: object; Targets: object[] },
  ) {
    const resource = declare(config);
    const params = (await resource.getParams()) as any;
    mockClient({
      describeRule: () => ({
        ...key,
        Arn: "arn:rule",
        EventPattern: pattern,
        State: "ENABLED",
        ...aws.rule,
      }),
      listTargetsByRule: () => ({ Targets: aws.Targets }),
    });
    const output = await resource.read!({
      Name: params.Name,
      EventBusName: params.EventBusName,
    });
    return decideDriftAction({
      resource,
      params,
      driftRead: { kind: "present", output: output as any, invalidFields: [] },
    }).decision;
  }

  const fn = { Id: "fn", Arn: "arn:fn" };

  test("plans nothing for targets that config has in another order than EventBridge", async () => {
    const ids = ["b", "a", "B", "_x", "10"];
    const Targets = ids.map((Id) => ({ Id, Arn: "arn:fn" }));

    await expect(
      driftOf(
        { Targets },
        // EventBridge lists upper case before lower case.
        {
          Targets: ["10", "B", "_x", "a", "b"].map((Id) => ({
            Id,
            Arn: "arn:fn",
          })),
        },
      ),
    ).resolves.toBe("noop");
  });

  test("plans nothing for an ECS target that leaves out the fields that EventBridge fills in", async () => {
    const ecs = { TaskDefinitionArn: "arn:task" };

    await expect(
      driftOf(
        { Targets: [{ ...fn, EcsParameters: ecs }] },
        {
          Targets: [
            {
              ...fn,
              EcsParameters: {
                ...ecs,
                TaskCount: 1,
                EnableECSManagedTags: false,
                EnableExecuteCommand: false,
              },
            },
          ],
        },
      ),
    ).resolves.toBe("noop");
  });

  test("plans an update for an ECS target whose task count differs", async () => {
    const ecs = { TaskDefinitionArn: "arn:task", TaskCount: 2 };

    await expect(
      driftOf(
        { Targets: [{ ...fn, EcsParameters: ecs }] },
        { Targets: [{ ...fn, EcsParameters: { ...ecs, TaskCount: 1 } }] },
      ),
    ).resolves.toBe("drift-update");
  });

  test("plans nothing for a rule whose bus is set by its ARN", async () => {
    await expect(
      driftOf(
        {
          EventBusName: "arn:aws:events:eu-west-2:123456789012:event-bus/shop",
        },
        // DescribeRule returns the bus's name.
        { rule: { EventBusName: "shop" }, Targets: [fn] },
      ),
    ).resolves.toBe("noop");
  });

  test("plans nothing for an enabled rule whose config sets no state", async () => {
    await expect(driftOf({}, { Targets: [fn] })).resolves.toBe("noop");
  });

  test("enables a rule that was disabled outside notation when config sets no state", async () => {
    await expect(
      driftOf({}, { rule: { State: "DISABLED" }, Targets: [fn] }),
    ).resolves.toBe("drift-update");
  });
});

describe("a rule's pattern and schedule", () => {
  test.each([
    "rate(1 minute)",
    "rate(5 minutes)",
    "rate(1 hour)",
    "rate(10 hours)",
    "rate(1 day)",
    "rate(2 days)",
    "rate(01 minute)",
    "rate(05 minutes)",
    "cron(0 9 ? * MON-FRI *)",
  ])("accepts the schedule %j", (ScheduleExpression) => {
    expect(() => declare({ ScheduleExpression })).not.toThrow();
  });

  test.each([
    "every day",
    "rate(5 minute)",
    "rate(1 minutes)",
    "rate(01 minutes)",
    "rate(0 minutes)",
    "rate(0 minute)",
    "rate(-5 minutes)",
    "rate(1.5 minutes)",
    "rate(2.0 minutes)",
    "rate(1 week)",
  ])("refuses the schedule %j when it is declared", (ScheduleExpression) => {
    expect(() => declare({ ScheduleExpression })).toThrow(
      "Invalid ScheduleExpression",
    );
  });

  const schedule = {
    EventPattern: undefined,
    ScheduleExpression: "rate(1 day)",
  };

  test.each([
    "default",
    "arn:aws:events:eu-west-2:123456789012:event-bus/default",
  ])("accepts a schedule on the bus %j", async (EventBusName) => {
    await expect(
      declare({ ...schedule, EventBusName }).planParams(),
    ).resolves.toMatchObject({ ScheduleExpression: "rate(1 day)" });
  });

  test.each(["shop", "arn:aws:events:eu-west-2:123456789012:event-bus/shop"])(
    "refuses a schedule on the custom bus %j at plan",
    async (EventBusName) => {
      await expect(
        declare({ ...schedule, EventBusName }).planParams(),
      ).rejects.toThrow("only on the default event bus");
    },
  );

  test("refuses a rule with neither a pattern nor a schedule at plan", async () => {
    await expect(
      declare({ EventPattern: undefined }).planParams(),
    ).rejects.toThrow("needs an EventPattern or a ScheduleExpression");
  });
});

describe("a rule's targets", () => {
  const targetsOf = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ Id: `fn-${i}`, Arn: "arn:fn" }));
  const transformer = (InputPathsMap: Record<string, string>) => ({
    InputTransformer: { InputTemplate: '"x"', InputPathsMap },
  });

  test.each<[string, object]>([
    ["an Id of 65 characters", { Id: "a".repeat(65) }],
    ["an Id with a space", { Id: "a b" }],
    ["Input with InputPath", { Input: "5", InputPath: "$.detail" }],
    ["Input with InputTransformer", { Input: "5", ...transformer({}) }],
    ["an Input of 8,193 characters", { Input: "1".repeat(8193) }],
    ["an InputPath of 257 characters", { InputPath: "$".repeat(257) }],
    ["an empty InputTemplate", { InputTransformer: { InputTemplate: "" } }],
    ["a placeholder name with a dot", transformer({ "a.b": "$.detail" })],
    [
      "a MessageGroupId of 101 characters",
      { SqsParameters: { MessageGroupId: "a".repeat(101) } },
    ],
    ["an empty RetryPolicy", { RetryPolicy: {} }],
    ["186 retries", { RetryPolicy: { MaximumRetryAttempts: 186 } }],
    ["1.5 retries", { RetryPolicy: { MaximumRetryAttempts: 1.5 } }],
    [
      "a maximum event age of 59 seconds",
      { RetryPolicy: { MaximumEventAgeInSeconds: 59 } },
    ],
  ])("refuses %s when it is declared", (_, fields) => {
    expect(() => declareTarget(fields)).toThrow("Invalid Targets");
  });

  test.each<[string, object]>([
    ["an Id of 64 characters", { Id: "a".repeat(64) }],
    ["an empty Input with InputPath", { Input: "", InputPath: "$.detail" }],
    ["an Input of 8,192 characters", { Input: "1".repeat(8192) }],
    [
      "the smallest RetryPolicy",
      {
        RetryPolicy: { MaximumRetryAttempts: 0, MaximumEventAgeInSeconds: 60 },
      },
    ],
    [
      "the largest RetryPolicy",
      {
        RetryPolicy: {
          MaximumRetryAttempts: 185,
          MaximumEventAgeInSeconds: 86_400,
        },
      },
    ],
  ])("accepts %s", (_, fields) => {
    expect(() => declareTarget(fields)).not.toThrow();
  });

  test("accepts 5 targets, and refuses 6 when they are declared", () => {
    expect(() => declare({ Targets: targetsOf(5) })).not.toThrow();
    expect(() => declare({ Targets: targetsOf(6) })).toThrow(
      "Expected at most 5 targets",
    );
  });

  test("refuses two targets of the same Id when they are declared", () => {
    const [target] = targetsOf(1);
    expect(() => declare({ Targets: [target!, target!] })).toThrow(
      "Expected each target to have its own Id",
    );
  });
});

test("the plan of a rule with one target stays exact when the target isn't known yet", async () => {
  const eventBus = new EventBus("bus", { config: { Name: "shop" } });
  const planned = new EventBridgeRule("planned", {
    config: {
      ...key,
      EventPattern: '{ "source": ["shop"] }',
      Targets: [{ Id: "bus", Arn: eventBus.outputRef("Arn") }],
    },
    dependencies: { lambda: { outputRef() {} } as any, eventBus },
  });

  await expect(planned.planParams()).resolves.toEqual({
    ...key,
    EventPattern: pattern,
    Targets: [{ Id: "bus", Arn: UNKNOWN_AFTER_APPLY }],
  });
});
