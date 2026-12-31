// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateScheduleInput,
  GetScheduleOutput,
} from "@notation/blueprints-aws-scheduler";
import { values } from "@notation/blueprints-aws-scheduler/schedule";
import { eventBridgeSchedulerClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";

export type ScheduleKey = {
  GroupName: string;
  Name: string;
};

type ScheduleTarget = v.InferOutput<typeof target>;

export type ScheduleUpdateParams = {
  ScheduleExpression: string;
  ScheduleExpressionTimezone?: string;
  StartDate?: Date | null;
  EndDate?: Date | null;
  Description?: string | null;
  State?: (typeof values)["State"][number];
  KmsKeyArn?: string | null;
  FlexibleTimeWindow: v.InferOutput<typeof flexibleTimeWindow>;
  ActionAfterCompletion?: "NONE";
  Target: ScheduleTarget;
};

export type ScheduleCreateParams = ScheduleKey & ScheduleUpdateParams;

export type ScheduleSchema = {
  Key: ScheduleKey;
  CreateParams: ScheduleCreateParams;
  UpdateParams: ScheduleUpdateParams;
  ReadResult: { Arn: string };
};

const schedule = resource<ScheduleSchema>({
  type: "aws/scheduler/Schedule",
  provider: "@notation/aws/resources",
  deletes: false,
  requireCreateResult: true,
  // Only a new name or group replaces a schedule, so both can exist. If the
  // create fails, the old schedule keeps running.
  replaceCreatesFirst: true,
});

const wholeNumber = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

// Scheduler answers 200 to a create of the name `.` and creates nothing.
const name = v.pipe(
  v.string(),
  v.regex(
    /^(?!\.{1,2}$)[0-9a-zA-Z\-_.]{1,64}$/,
    "Expected 1 to 64 letters, digits and - _ . but not only . or ..",
  ),
);

/**
 * Whether the expression is not a one-time expression, or has a time that
 * exists. Scheduler accepts times such as 30 February, and the blueprint
 * doesn't know when such a schedule runs.
 */
function hasRealTime(expression: string): boolean {
  if (!expression.startsWith("at(")) return true;
  const time = /^at\((\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\)$/.exec(expression)?.[1];
  if (!time) return false;
  const date = new Date(`${time}Z`);
  return (
    !Number.isNaN(date.getTime()) &&
    date.toISOString().startsWith(time) &&
    date.getUTCFullYear() <= 2199
  );
}

const flexibleTimeWindow = v.variant("Mode", [
  v.object({ Mode: v.literal("OFF") }),
  v.object({
    Mode: v.literal("FLEXIBLE"),
    MaximumWindowInMinutes: wholeNumber(1, 1_440),
  }),
]);

const ecsParameters = v.object({
  TaskDefinitionArn: v.string(),
  TaskCount: v.optional(wholeNumber(1, 10)),
  LaunchType: v.optional(v.picklist(values["Target.EcsParameters.LaunchType"])),
  NetworkConfiguration: v.optional(
    v.object({
      awsvpcConfiguration: v.optional(
        v.object({
          Subnets: v.array(v.string()),
          SecurityGroups: v.optional(v.array(v.string())),
          AssignPublicIp: v.optional(
            v.picklist(
              values[
                "Target.EcsParameters.NetworkConfiguration.awsvpcConfiguration.AssignPublicIp"
              ],
            ),
          ),
        }),
      ),
    }),
  ),
  PlatformVersion: v.optional(v.string()),
  Group: v.optional(v.string()),
  CapacityProviderStrategy: v.optional(
    v.array(
      // Scheduler returns 0 for a weight or a base that isn't set, so both
      // are required.
      v.object({
        capacityProvider: v.string(),
        weight: wholeNumber(0, 1_000),
        base: wholeNumber(0, 100_000),
      }),
    ),
  ),
  EnableECSManagedTags: v.optional(v.boolean()),
  EnableExecuteCommand: v.optional(v.boolean()),
  PlacementConstraints: v.optional(
    v.array(
      v.object({
        type: v.optional(
          v.picklist(
            values["Target.EcsParameters.PlacementConstraints[].type"],
          ),
        ),
        expression: v.optional(v.string()),
      }),
    ),
  ),
  PlacementStrategy: v.optional(
    v.array(
      v.object({
        type: v.optional(
          v.picklist(values["Target.EcsParameters.PlacementStrategy[].type"]),
        ),
        field: v.optional(v.string()),
      }),
    ),
  ),
  PropagateTags: v.optional(
    v.picklist(values["Target.EcsParameters.PropagateTags"]),
  ),
  ReferenceId: v.optional(v.string()),
});

// Left out: EcsParameters.Tags, because the blueprint doesn't know which form
// ECS reads, and the parameters of `eventsv2` buses, because it doesn't know
// an ARN of such a bus that Scheduler accepts.
const target = v.object({
  /**
   * The ARN of the resource to call, or
   * `arn:aws:scheduler:::aws-sdk:{service}:{apiAction}` to call an AWS API.
   * Scheduler doesn't check that the resource exists.
   */
  Arn: v.string(),
  /**
   * The role that Scheduler assumes to call the target. It must trust
   * `scheduler.amazonaws.com`. Scheduler doesn't check that the role may call
   * the target.
   */
  RoleArn: v.string(),
  /** What the target receives. For an AWS API, its parameters as JSON. */
  Input: v.optional(v.pipe(v.string(), v.minLength(1))),
  /** The standard SQS queue that receives the events that fail. */
  DeadLetterConfig: v.optional(v.object({ Arn: v.string() })),
  /** 185 retries within 86,400 seconds when not set. */
  RetryPolicy: v.optional(
    v.object({
      MaximumEventAgeInSeconds: v.optional(wholeNumber(60, 86_400)),
      MaximumRetryAttempts: v.optional(wholeNumber(0, 185)),
    }),
  ),
  /** Required for a FIFO queue. Reads leave out an empty object. */
  SqsParameters: v.optional(v.object({ MessageGroupId: v.string() })),
  KinesisParameters: v.optional(v.object({ PartitionKey: v.string() })),
  EventBridgeParameters: v.optional(
    v.object({ DetailType: v.string(), Source: v.string() }),
  ),
  /** Required for a SageMaker pipeline. The list can be empty. */
  SageMakerPipelineParameters: v.optional(
    v.object({
      PipelineParameterList: v.array(
        v.object({ Name: v.string(), Value: v.string() }),
      ),
    }),
  ),
  /** Required for an ECS cluster. */
  EcsParameters: v.optional(ecsParameters),
});

const scheduleItems = {
  /** The schedule group, such as `default`. The group must exist. */
  GroupName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: name,
  },
  /** Unique within the group. Case-sensitive. */
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: name,
  },
  /** Only a replace changes it. */
  Arn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /**
   * `at(yyyy-mm-ddThh:mm:ss)`, `rate(value unit)` or
   * `cron(minutes hours day-of-month month day-of-week year)`.
   */
  ScheduleExpression: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.maxLength(256),
      v.regex(
        /^(at|cron|rate)\(.+\)$/,
        "Expected at(...), cron(...) or rate(...)",
      ),
      v.check(
        hasRealTime,
        "Expected at(yyyy-mm-ddThh:mm:ss) with a date that exists, up to the year 2199",
      ),
    ),
  },
  /**
   * The time zone of the expression. Abbreviations such as `EST` are refused,
   * because Scheduler returns them as an offset.
   */
  ScheduleExpressionTimezone: {
    propertyType: "param",
    presence: "optional",
    default: "UTC",
    value: v.pipe(
      v.string(),
      v.maxLength(50),
      v.regex(
        /^(UTC|[+-](?!00:00)\d\d:\d\d|[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+)$/,
        "Expected UTC, a time zone such as Europe/London or an offset such as +01:00",
      ),
    ),
  },
  /** When a recurring schedule starts. A one-time schedule ignores it. */
  StartDate: {
    propertyType: "param",
    presence: "optional",
    default: null,
    value: v.nullable(v.date()),
  },
  /** When a recurring schedule ends. A one-time schedule ignores it. */
  EndDate: {
    propertyType: "param",
    presence: "optional",
    default: null,
    value: v.nullable(v.date()),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    default: null,
    value: v.nullable(v.pipe(v.string(), v.maxLength(512))),
  },
  /** A disabled schedule doesn't call its target. */
  State: {
    propertyType: "param",
    presence: "optional",
    default: "ENABLED",
    value: v.picklist(values.State),
  },
  /**
   * The ARN of a symmetric KMS key, or of its alias, that encrypts `Input`.
   * The execution role needs `kms:Decrypt` on the key.
   */
  KmsKeyArn: {
    propertyType: "param",
    presence: "optional",
    default: null,
    value: v.nullable(v.string()),
  },
  /** `{ Mode: "OFF" }` calls the target at the scheduled time. */
  FlexibleTimeWindow: {
    propertyType: "param",
    presence: "required",
    value: flexibleTimeWindow,
  },
  /**
   * Scheduler's `DELETE` is refused. Scheduler would delete the completed
   * schedule, and the next deploy would create it and could run it again.
   */
  ActionAfterCompletion: {
    propertyType: "param",
    presence: "optional",
    default: "NONE",
    value: v.literal(
      "NONE",
      'Expected "NONE". Scheduler deletes a completed schedule that has "DELETE", and the next deploy would create it and could run it again',
    ),
  },
  Target: {
    propertyType: "param",
    presence: "required",
    value: target,
  },
} as const;

/**
 * An EventBridge Scheduler schedule, which calls one target at a rate, on a
 * cron expression or once. A new name or group replaces the schedule. Create
 * fails when the group already has a schedule with the name. Delete succeeds
 * when the schedule is already gone.
 *
 * Follows the blueprint `aws/scheduler/schedule` at version 1.0.0.
 */
export const Schedule = schedule.defineSchema(scheduleItems).defineOperations({
  // CreateSchedule never changes an existing schedule, so no read is needed
  // first.
  create: async (params) => {
    try {
      await eventBridgeSchedulerClient().createSchedule(
        toRequest(params, params),
      );
    } catch (error) {
      const known = matchError(error);
      if (known?.kind === "already exists") {
        throw new Error(
          `${(error as Error).message} Deploy doesn't take over a schedule. Choose another name, or delete the schedule if you are sure that an earlier run of this deployment made it.`,
          { cause: error },
        );
      }
      throw (
        rolePropagationError(error) ??
        mapToStandardCreateError(error, { known })
      );
    }
  },

  read: async (key, _context, params) => {
    const scheduler = eventBridgeSchedulerClient();
    let output: GetScheduleOutput;
    try {
      output = await scheduler.getSchedule(toKey(key));
    } catch (error) {
      const known = matchError(error, scheduler.getSchedule);
      if (known?.kind === "not found") {
        throw new ResourceNotFoundError("Schedule was not found", {
          cause: error,
        });
      }
      throw mapToStandardError(error, { known });
    }
    return {
      ...toKey(key),
      Arn: output.Arn,
      ScheduleExpression: output.ScheduleExpression,
      ScheduleExpressionTimezone: output.ScheduleExpressionTimezone,
      StartDate: output.StartDate ?? null,
      EndDate: output.EndDate ?? null,
      Description: output.Description ?? null,
      State: output.State,
      KmsKeyArn: output.KmsKeyArn ?? null,
      FlexibleTimeWindow: output.FlexibleTimeWindow,
      // Deploy warns about "DELETE" and sets it back to "NONE".
      ActionAfterCompletion: output.ActionAfterCompletion as "NONE",
      Target: withoutRetryDefaults(
        output.Target as ScheduleTarget,
        params?.Target,
      ),
    };
  },

  // UpdateSchedule resets each optional field that the request leaves out,
  // so the request has every param.
  update: async (key, _patch, params) => {
    try {
      await eventBridgeSchedulerClient().updateSchedule(toRequest(key, params));
    } catch (error) {
      throw rolePropagationError(error) ?? mapToStandardError(error);
    }
  },

  delete: async (key) => {
    const scheduler = eventBridgeSchedulerClient();
    try {
      await scheduler.deleteSchedule(toKey(key));
    } catch (error) {
      const known = matchError(error, scheduler.deleteSchedule);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },
});

const toKey = ({ GroupName, Name }: ScheduleKey): ScheduleKey => ({
  GroupName,
  Name,
});

const toRequest = (
  key: ScheduleKey,
  params: ScheduleUpdateParams,
): CreateScheduleInput => ({
  ...toKey(key),
  ScheduleExpression: params.ScheduleExpression,
  ScheduleExpressionTimezone: params.ScheduleExpressionTimezone,
  StartDate: params.StartDate ?? undefined,
  EndDate: params.EndDate ?? undefined,
  Description: params.Description ?? undefined,
  State: params.State,
  KmsKeyArn: params.KmsKeyArn ?? undefined,
  FlexibleTimeWindow: params.FlexibleTimeWindow,
  ActionAfterCompletion: params.ActionAfterCompletion,
  Target: params.Target,
});

const RETRY_DEFAULTS = {
  MaximumEventAgeInSeconds: 86_400,
  MaximumRetryAttempts: 185,
};

/**
 * Returns the target without the retry defaults that Scheduler filled in.
 * Deploy compares the whole target, so a default that config leaves out would
 * count as a change on each deploy.
 */
function withoutRetryDefaults(
  { RetryPolicy = {}, ...rest }: ScheduleTarget,
  desired: Partial<ScheduleTarget> | undefined,
): ScheduleTarget {
  const policy = { ...RetryPolicy };
  for (const field of [
    "MaximumEventAgeInSeconds",
    "MaximumRetryAttempts",
  ] as const) {
    if (
      desired?.RetryPolicy?.[field] === undefined &&
      policy[field] === RETRY_DEFAULTS[field]
    ) {
      delete policy[field];
    }
  }
  return desired?.RetryPolicy || Object.keys(policy).length > 0
    ? { ...rest, RetryPolicy: policy }
    : rest;
}

/**
 * Returns a pending error, so that deploy tries again, when Scheduler can't
 * assume the role. The blueprint `aws/iam/role` says that a new role or trust
 * policy can take a few seconds to apply. Scheduler gives the same answer for
 * a role that doesn't trust it, so deploy then gives up after its attempts.
 */
function rolePropagationError(
  error: unknown,
): ResourceOperationPendingError | undefined {
  const known = matchError(error);
  if (known?.kind !== "permission" || known.code !== "ValidationException") {
    return undefined;
  }
  return new ResourceOperationPendingError(
    "Waiting for Scheduler to accept the role",
    {
      retryAfterMs: 2_000,
      cause: error,
      advice:
        "Check that the role in Target.RoleArn exists and that scheduler.amazonaws.com can assume it.",
    },
  );
}

export type ScheduleInstance = InstanceType<typeof Schedule>;
