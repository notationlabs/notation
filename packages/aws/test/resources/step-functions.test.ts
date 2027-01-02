import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AwsError } from "@notation/blueprints-aws-sfn";
import {
  credentialMarker,
  ResourceAlreadyExistsError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type BaseResource,
} from "@notation/resource";
import {
  StepFunctionsActivity,
  StepFunctionsStateMachine,
} from "src/resources/sfn";
import { stepFunctionsClient } from "src/resources/sfn/client";

vi.mock("src/resources/context", async (original) => ({
  ...(await original<object>()),
  getAwsAccountId: async () => "123456789012",
}));

const config = {
  Name: "orders",
  Definition: { StartAt: "End", States: { End: { Type: "Succeed" } } },
  RoleArn: "arn:aws:iam::123456789012:role/orders",
};
const machine = new StepFunctionsStateMachine("orders", { config });
const activity = new StepFunctionsActivity("approve", {
  config: { Name: "approve" },
});
const machineArn = "arn:aws:states:eu-west-2:123456789012:stateMachine:orders";
const live = {
  stateMachineArn: machineArn,
  status: "ACTIVE",
  definition: JSON.stringify(config.Definition, null, 2),
  roleArn: config.RoleArn,
  loggingConfiguration: { level: "OFF", includeExecutionData: false },
  tracingConfiguration: { enabled: false },
  encryptionConfiguration: { type: "AWS_OWNED_KEY" },
};

function answer(method: string, run: (input: any) => unknown = () => {}) {
  return vi
    .spyOn(stepFunctionsClient() as any, method)
    .mockImplementation(async (input) => run(input) ?? {});
}

const failure =
  (call: string, code: string, kind: "not found" | "already exists") => () => {
    const details = { code, status: 400 };
    const matched = { kind, ...details };
    throw new AwsError({
      service: "sfn",
      call,
      message: code,
      ...details,
      matched,
    });
  };
const noMachine = failure(
  "DescribeStateMachine",
  "StateMachineDoesNotExist",
  "not found",
);

beforeEach(() => {
  vi.stubEnv("AWS_REGION", "eu-west-2");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("refuses a state machine that exists, without offering it to deploy", async () => {
  answer("describeStateMachine", () => live);
  const create = answer("createStateMachine");
  const error = await machine.create(config).catch((error) => error);
  expect(error.message).toContain("orders already exists");
  expect(ResourceAlreadyExistsError.is(error)).toBe(false);
  expect(create).not.toHaveBeenCalled();
});

it("refuses a state machine that appears after the check", async () => {
  answer("describeStateMachine", noMachine);
  answer(
    "createStateMachine",
    failure(
      "CreateStateMachine",
      "StateMachineAlreadyExists",
      "already exists",
    ),
  );
  const error = await machine.create(config).catch((error) => error);
  expect(error.message).toContain("orders already exists");
  expect(ResourceAlreadyExistsError.is(error)).toBe(false);
});

it("refuses an activity that exists", async () => {
  answer("describeActivity", () => ({ activityArn: "arn" }));
  const create = answer("createActivity");
  const error = await activity
    .create({ Name: "approve" })
    .catch((error) => error);
  expect(error.message).toContain("approve already exists");
  expect(ResourceAlreadyExistsError.is(error)).toBe(false);
  expect(create).not.toHaveBeenCalled();
});

it("reads the settings in the form of the config", async () => {
  const read = answer("describeStateMachine", () => ({
    ...live,
    // AWS can keep the destination when the level is OFF.
    loggingConfiguration: { ...live.loggingConfiguration, destinations: [{}] },
    encryptionConfiguration: {
      type: "AWS_OWNED_KEY",
      __type: "com.amazonaws.swf.base.model#EncryptionConfiguration",
    },
  }));
  answer("listTagsForResource", () => ({
    tags: [
      { key: "team", value: "shop" },
      { key: "aws:set", value: "by AWS" },
    ],
  }));
  await expect(machine.read!({ Name: "orders" })).resolves.toEqual({
    Name: "orders",
    StateMachineArn: machineArn,
    Definition: config.Definition,
    RoleArn: config.RoleArn,
    LoggingConfiguration: { level: "OFF" },
    TracingConfiguration: { enabled: false },
    EncryptionConfiguration: { type: "AWS_OWNED_KEY" },
    Tags: { team: "shop" },
  });
  expect(read).toHaveBeenCalledWith({
    stateMachineArn: machineArn,
    includedData: "ALL_DATA",
  });
});

it("reads the log group without the members that AWS adds", async () => {
  const destinations = [{ cloudWatchLogsLogGroup: { logGroupArn: "arn:x:*" } }];
  answer("describeStateMachine", () => ({
    ...live,
    loggingConfiguration: {
      level: "ERROR",
      includeExecutionData: false,
      destinations: [{ ...destinations[0], __type: "LogDestination" }],
    },
  }));
  answer("listTagsForResource", () => ({ tags: [] }));
  await expect(machine.read!({ Name: "orders" })).resolves.toHaveProperty(
    "LoggingConfiguration",
    { level: "ERROR", includeExecutionData: false, destinations },
  );
});

it("counts a state machine that is being deleted as missing", async () => {
  answer("describeStateMachine", () => ({ ...live, status: "DELETING" }));
  const error = await machine.read!({ Name: "orders" }).catch((error) => error);
  expect(ResourceNotFoundError.is(error)).toBe(true);
});

it("puts back the defaults of settings that the config no longer has", async () => {
  const update = answer("updateStateMachine");
  await machine.update!(
    { Name: "orders" },
    { LoggingConfiguration: undefined } as never,
    config,
    {} as never,
  );
  expect(update).toHaveBeenCalledWith({
    stateMachineArn: machineArn,
    definition: JSON.stringify(config.Definition),
    roleArn: config.RoleArn,
    loggingConfiguration: { level: "OFF" },
    tracingConfiguration: { enabled: false },
    encryptionConfiguration: { type: "AWS_OWNED_KEY" },
  });
});

it("makes no new revision when only the tags change", async () => {
  const update = answer("updateStateMachine");
  answer("listTagsForResource", () => ({ tags: [{ key: "old", value: "1" }] }));
  const untag = answer("untagResource");
  const tag = answer("tagResource");
  const Tags = { team: "shop" };
  await machine.update!(
    { Name: "orders" },
    { Tags } as never,
    { ...config, Tags },
    {} as never,
  );
  expect(update).not.toHaveBeenCalled();
  expect(untag).toHaveBeenCalledWith({
    resourceArn: machineArn,
    tagKeys: ["old"],
  });
  expect(tag).toHaveBeenCalledWith({
    resourceArn: machineArn,
    tags: [{ key: "team", value: "shop" }],
  });
});

// Someone can make a state machine with the same name once the first is gone,
// so a second call could delete theirs.
it("deletes once, and waits until the state machine is gone", async () => {
  const remove = answer("deleteStateMachine");
  answer("describeStateMachine", () => ({ ...live, status: "DELETING" }));
  const key = { Name: "orders" };
  const error = await machine.delete(key, {} as never).catch((error) => error);
  expect(ResourceOperationPendingError.is(error)).toBe(true);
  answer("describeStateMachine", noMachine);
  await machine.delete(key, {} as never, error.callbackContext);
  expect(remove).toHaveBeenCalledTimes(1);
});

it("refuses a credential in the definition", () => {
  const reject = (machine as BaseResource).rejectChange!;
  const Result = credentialMarker("std:env:key", "value", "1");
  const Definition = {
    StartAt: "End",
    States: { End: { Type: "Pass", Result, End: true } },
  };
  const context = { replace: false };
  expect(reject(config, { ...config, Definition }, context)).toContain(
    "can't hold a credential",
  );
  expect(reject(config, config, context)).toBeUndefined();
  expect(reject(config, undefined, context)).toBeUndefined();
});
