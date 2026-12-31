import { afterEach, describe, expect, it, vi } from "vitest";
import { AwsError, type ErrorEntry } from "@notation/blueprints-aws-scheduler";
import { decideDriftAction } from "@notation/reconciler";
import {
  ResourceAlreadyExistsError,
  ResourceOperationPendingError,
  validateValues,
} from "@notation/resource";
import { eventBridgeSchedulerClient } from "src/resources/utils/aws-clients";
import { Schedule } from "src/resources/scheduler";

const config = {
  GroupName: "default",
  Name: "nightly",
  ScheduleExpression: "cron(0 9 * * ? *)",
  FlexibleTimeWindow: { Mode: "OFF" as const },
  Target: {
    Arn: "arn:aws:sqs:eu-west-2:123456789012:jobs",
    RoleArn: "arn:aws:iam::123456789012:role/scheduler",
  },
};
type Config = ConstructorParameters<typeof Schedule>[1]["config"];

const declare = (changes: object = {}) =>
  new Schedule("nightly", { config: { ...config, ...changes } as Config });

/** What GetSchedule returns for `config`, with Scheduler's defaults. */
const stored = {
  ...config,
  Arn: "arn:aws:scheduler:eu-west-2:123456789012:schedule/default/nightly",
  ScheduleExpressionTimezone: "UTC",
  State: "ENABLED",
  ActionAfterCompletion: "NONE",
  Target: {
    ...config.Target,
    RetryPolicy: {
      MaximumEventAgeInSeconds: 86_400,
      MaximumRetryAttempts: 185,
    },
  },
};

function answer(
  method: "createSchedule" | "getSchedule" | "updateSchedule",
  run: () => unknown,
) {
  return vi
    .spyOn(eventBridgeSchedulerClient() as any, method)
    .mockImplementation(async () => run());
}

const refusal = (message: string, status: number, matched: ErrorEntry) =>
  new AwsError({
    service: "scheduler",
    call: "CreateSchedule",
    status,
    code: matched.code!,
    message,
    matched,
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("drift", () => {
  async function decide(changes: object, output: object) {
    const schedule = declare(changes);
    const params = await schedule.getParams();
    answer("getSchedule", () => output);
    const read = await schedule.read!(config, undefined, params);
    return decideDriftAction({
      resource: schedule,
      params,
      driftRead: { kind: "present", output: read as any, invalidFields: [] },
    }).decision;
  }
  const retry = (RetryPolicy: object) => ({
    Target: { ...config.Target, RetryPolicy },
  });

  it("ignores the retry defaults that config leaves out", async () => {
    await expect(decide({}, stored)).resolves.toBe("noop");
    await expect(decide(retry({}), stored)).resolves.toBe("noop");
    await expect(
      decide(retry({ MaximumRetryAttempts: 185 }), stored),
    ).resolves.toBe("noop");
  });

  it("repairs a retry policy, and an end date that config leaves out", async () => {
    await expect(
      decide(retry({ MaximumRetryAttempts: 3 }), stored),
    ).resolves.toBe("drift-update");
    await expect(
      decide(
        {},
        {
          ...stored,
          Target: {
            ...stored.Target,
            RetryPolicy: {
              ...stored.Target.RetryPolicy,
              MaximumRetryAttempts: 0,
            },
          },
        },
      ),
    ).resolves.toBe("drift-update");
    await expect(
      decide({}, { ...stored, EndDate: new Date("2030-01-01T00:00:00Z") }),
    ).resolves.toBe("drift-update");
  });
});

describe("a refused write", () => {
  it("waits for a new role on create and update", async () => {
    const message =
      "The execution role you provide must allow AWS EventBridge Scheduler to assume the role.";
    const refuse = () => {
      throw refusal(message, 400, {
        kind: "permission",
        code: "ValidationException",
        status: 400,
        message,
      });
    };
    answer("createSchedule", refuse);
    answer("updateSchedule", refuse);
    const schedule = declare();
    const params = (await schedule.getParams()) as any;

    await expect(schedule.create(params)).rejects.toSatisfy(
      ResourceOperationPendingError.is,
    );
    await expect(
      schedule.update!(config, {} as any, params, {} as any),
    ).rejects.toSatisfy(ResourceOperationPendingError.is);
  });

  it("doesn't take over a schedule that exists", async () => {
    answer("createSchedule", () => {
      throw refusal("Schedule nightly already exists.", 409, {
        kind: "already exists",
        code: "ConflictException",
        status: 409,
      });
    });
    const schedule = declare();
    const error = await schedule
      .create((await schedule.getParams()) as any)
      .catch((error: unknown) => error);

    expect(ResourceAlreadyExistsError.is(error)).toBe(false);
    expect(String(error)).toContain("Deploy doesn't take over a schedule");
  });
});

describe("validation", () => {
  const check = async (values: object) =>
    validateValues(declare(), values as any, "create");

  it.each([
    { ScheduleExpression: "at(2035-02-28T00:00:00)" },
    { ScheduleExpression: "rate(5 minutes)" },
    { ScheduleExpressionTimezone: "America/Argentina/Buenos_Aires" },
    { ScheduleExpressionTimezone: "+01:00" },
    { Name: "nightly.v2" },
  ])("accepts %j", async (values) => {
    await expect(check(values)).resolves.toBeUndefined();
  });

  it.each([
    { ScheduleExpression: "at(2035-02-30T00:00:00)" },
    { ScheduleExpression: "at(2035-01-01T00:00)" },
    { ScheduleExpression: "at(2300-01-01T00:00:00)" },
    { ScheduleExpressionTimezone: "EST" },
    { ScheduleExpressionTimezone: "+00:00" },
    { ActionAfterCompletion: "DELETE" },
    { Name: "." },
    { GroupName: ".." },
  ])("refuses %j", async (values) => {
    await expect(check(values)).rejects.toThrow();
  });
});
