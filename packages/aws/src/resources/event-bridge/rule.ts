import * as v from "valibot";
import {
  resource,
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  DescribeRuleInput,
  DescribeRuleOutput,
  ListTargetsByRuleOutput,
  PutRuleInput,
  PutTargetsInput,
  PutTargetsOutput,
  RemoveTargetsOutput,
} from "@notation/blueprints-aws-eventbridge";
import { values as ruleValues } from "@notation/blueprints-aws-eventbridge/rule";
import { values as targetValues } from "@notation/blueprints-aws-eventbridge/target";
import { AwsSchema } from "src/resources/utils/types";
import { nameBase } from "src/id";
import { eventBridgeClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";
import { LambdaFunctionInstance } from "../lambda";
import {
  EventBus,
  type DefaultEventBusInstance,
  type EventBusInstance,
} from "./event-bus";

type Targets = PutTargetsInput["Targets"];

// The rule's tags are left out, because PutRule sets them only when it
// creates the rule, and ignores them after that.
type RuleParams = Omit<PutRuleInput, "Tags"> & { Targets: Targets };

export type EventBridgeRuleSchema = AwsSchema<{
  Key: DescribeRuleInput;
  CreateParams: RuleParams;
  UpdateParams: RuleParams;
  // The read returns the fields of DescribeRule and the rule's targets.
  ReadResult: Partial<
    DescribeRuleOutput & { Targets: ListTargetsByRuleOutput["Targets"] }
  >;
}>;

export type EventBridgeRuleDependencies = {
  lambda: LambdaFunctionInstance;
  // The rule's bus, so that the bus is made before the rule and deleted
  // after it. `EventBusName` holds the bus's name.
  eventBus?: EventBusInstance | DefaultEventBusInstance;
};

/**
 * The error code of a failed entry that can succeed when the call is made
 * again.
 */
const RETRYABLE_TARGET_ERROR = "ConcurrentModificationException";

// PutTargets and RemoveTargets can answer 200 and still not put or remove a
// target, listing it in FailedEntries, so a partially failed call has to be
// detected here. A call with a failed entry counts as a failed call. The
// call is retried when every failed entry can succeed later.
function assertNoFailedTargets(
  action: string,
  rule: string | undefined,
  result: PutTargetsOutput | RemoveTargetsOutput,
) {
  const failed = result.FailedEntries ?? [];
  if (!result.FailedEntryCount && failed.length === 0) return;

  const details = failed
    .map(
      (entry) =>
        `  - ${entry.TargetId ?? "(unknown target)"}: ${entry.ErrorCode ?? "UnknownError"}${entry.ErrorMessage ? ` - ${entry.ErrorMessage}` : ""}`,
    )
    .join("\n");
  const count = result.FailedEntryCount || failed.length;

  const error = new Error(
    `Failed to ${action} ${count} target(s) on EventBridge rule "${rule}"` +
      (details ? `:\n${details}` : ""),
  );
  const retryable =
    failed.length > 0 &&
    failed.every((entry) => entry.ErrorCode === RETRYABLE_TARGET_ERROR);
  throw retryable
    ? mapToStandardError(error, {
        known: { kind: "retry", code: RETRYABLE_TARGET_ERROR },
      })
    : error;
}

const eventBridgeRule = resource<EventBridgeRuleSchema>({
  type: "aws/eventBridge/rule",
  provider: "@notation/aws/resources",
  deletes: false,
  // AWS refuses to delete a bus that has rules. The default bus is never
  // deleted, so it is not listed.
  blocksDeleteOf: [EventBus.type],
});

// PutTargets cuts off the fraction of a number, so the read would differ.
const wholeNumber = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

const keyValue = v.object({ Key: v.string(), Value: v.string() });

const ecsParameters = v.object({
  TaskDefinitionArn: v.string(),
  TaskCount: v.optional(v.number()),
  LaunchType: v.optional(v.picklist(targetValues["EcsParameters.LaunchType"])),
  NetworkConfiguration: v.optional(
    v.object({
      awsvpcConfiguration: v.optional(
        v.object({
          Subnets: v.array(v.string()),
          SecurityGroups: v.optional(v.array(v.string())),
          AssignPublicIp: v.optional(
            v.picklist(
              targetValues[
                "EcsParameters.NetworkConfiguration.awsvpcConfiguration.AssignPublicIp"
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
      v.object({
        capacityProvider: v.string(),
        weight: v.optional(v.number()),
        base: v.optional(v.number()),
      }),
    ),
  ),
  EnableECSManagedTags: v.optional(v.boolean()),
  EnableExecuteCommand: v.optional(v.boolean()),
  PlacementConstraints: v.optional(
    v.array(
      v.object({
        type: v.optional(
          v.picklist(targetValues["EcsParameters.PlacementConstraints[].type"]),
        ),
        expression: v.optional(v.string()),
      }),
    ),
  ),
  PlacementStrategy: v.optional(
    v.array(
      v.object({
        type: v.optional(
          v.picklist(targetValues["EcsParameters.PlacementStrategy[].type"]),
        ),
        field: v.optional(v.string()),
      }),
    ),
  ),
  PropagateTags: v.optional(
    v.picklist(targetValues["EcsParameters.PropagateTags"]),
  ),
  ReferenceId: v.optional(v.string()),
  Tags: v.optional(v.array(keyValue)),
});

// Each limit is one that PutTargets refuses a target over.
const targetFields = v.object({
  Id: v.pipe(
    v.string(),
    v.regex(
      /^[.\-_A-Za-z0-9]{1,64}$/,
      "Expected 1 to 64 letters, digits and . - _",
    ),
  ),
  Arn: v.string(),
  RoleArn: v.optional(v.string()),
  Input: v.optional(v.pipe(v.string(), v.maxLength(8192))),
  InputPath: v.optional(v.pipe(v.string(), v.maxLength(256))),
  InputTransformer: v.optional(
    v.object({
      InputPathsMap: v.optional(
        v.pipe(
          v.record(
            v.pipe(
              v.string(),
              v.regex(
                /^[A-Za-z0-9_-]{1,256}$/,
                "Expected a name of 1 to 256 letters, digits, - and _",
              ),
            ),
            v.string(),
          ),
          v.maxEntries(100),
        ),
      ),
      InputTemplate: v.pipe(v.string(), v.minLength(1), v.maxLength(8192)),
    }),
  ),
  KinesisParameters: v.optional(v.object({ PartitionKeyPath: v.string() })),
  RunCommandParameters: v.optional(
    v.object({
      RunCommandTargets: v.array(
        v.object({ Key: v.string(), Values: v.array(v.string()) }),
      ),
    }),
  ),
  EcsParameters: v.optional(ecsParameters),
  BatchParameters: v.optional(
    v.object({
      JobDefinition: v.string(),
      JobName: v.string(),
      ArrayProperties: v.optional(v.object({ Size: v.optional(v.number()) })),
      RetryStrategy: v.optional(v.object({ Attempts: v.optional(v.number()) })),
    }),
  ),
  SqsParameters: v.optional(
    v.object({
      MessageGroupId: v.optional(v.pipe(v.string(), v.maxLength(100))),
    }),
  ),
  HttpParameters: v.optional(
    v.object({
      PathParameterValues: v.optional(v.array(v.string())),
      HeaderParameters: v.optional(v.record(v.string(), v.string())),
      QueryStringParameters: v.optional(v.record(v.string(), v.string())),
    }),
  ),
  RedshiftDataParameters: v.optional(
    v.object({
      SecretManagerArn: v.optional(v.string()),
      Database: v.string(),
      DbUser: v.optional(v.string()),
      Sql: v.optional(v.string()),
      StatementName: v.optional(v.string()),
      WithEvent: v.optional(v.boolean()),
      Sqls: v.optional(v.array(v.string())),
    }),
  ),
  SageMakerPipelineParameters: v.optional(
    v.object({
      PipelineParameterList: v.optional(
        v.array(v.object({ Name: v.string(), Value: v.string() })),
      ),
    }),
  ),
  DeadLetterConfig: v.optional(v.object({ Arn: v.string() })),
  RetryPolicy: v.optional(
    v.pipe(
      v.object({
        MaximumRetryAttempts: v.optional(wholeNumber(0, 185)),
        MaximumEventAgeInSeconds: v.optional(wholeNumber(60, 86_400)),
      }),
      v.check(
        (policy) =>
          policy.MaximumRetryAttempts !== undefined ||
          policy.MaximumEventAgeInSeconds !== undefined,
        "Expected MaximumRetryAttempts or MaximumEventAgeInSeconds",
      ),
    ),
  ),
  AppSyncParameters: v.optional(
    v.object({ GraphQLOperation: v.optional(v.string()) }),
  ),
});

const target = v.pipe(
  targetFields,
  // An empty Input or InputPath counts as unset.
  v.check(
    ({ Input, InputPath, InputTransformer }) =>
      [Input, InputPath, InputTransformer].filter(Boolean).length <= 1,
    "Expected only one of Input, InputPath and InputTransformer",
  ),
);

/**
 * Matches a cron or a rate expression. A rate is a whole number from 1, with
 * a singular unit for 1 and a plural unit above 1. PutRule accepts leading
 * zeros, and accepts an empty expression on a rule that has a pattern.
 */
const SCHEDULE_EXPRESSION =
  /^(|cron\(.+\)|rate\(0*1 (minute|hour|day)\)|rate\(0*([2-9]|[1-9]\d+) (minutes|hours|days)\))$/;

const eventBridgeRuleSchema = eventBridgeRule.defineSchema({
  Name: {
    presence: "required",
    primaryKey: true,
    propertyType: "param",
    value: v.string(),
    // [.\-_A-Za-z0-9], unique per event bus
    physicalName: { maxLength: 64, base: nameBase },
  },
  EventBusName: {
    presence: "required",
    propertyType: "param",
    secondaryKey: true,
    value: v.string(),
  },
  ScheduleExpression: {
    presence: "optional",
    propertyType: "param",
    value: v.pipe(
      v.string(),
      v.regex(
        SCHEDULE_EXPRESSION,
        "Expected cron(...), or a rate of a whole number and its unit, such as rate(1 minute) or rate(5 minutes)",
      ),
    ),
  },
  EventPattern: {
    // Note: this is a JSON string representation of an event pattern:
    // (https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-event-patterns.html#eb-filtering-data-types)
    presence: "optional",
    propertyType: "param",
    value: v.string(),
  },
  State: {
    presence: "optional",
    propertyType: "param",
    value: v.picklist(ruleValues.State),
    default: "ENABLED",
  },
  Targets: {
    presence: "required",
    propertyType: "param",
    value: v.pipe(
      v.array(target),
      v.maxLength(5, "Expected at most 5 targets"),
      v.check(
        (targets) =>
          new Set(targets.map(({ Id }) => Id)).size === targets.length,
        "Expected each target to have its own Id",
      ),
    ),
  },
  Arn: {
    presence: "required",
    propertyType: "computed",
    value: v.string(),
    immutable: true,
  },
});

/**
 * An EventBridge rule and its targets. Create fails when a rule of the same
 * name exists on the bus, since PutRule would change that rule. Delete
 * removes the rule's targets first, and succeeds when the rule is already
 * gone.
 *
 * Follows the blueprint `aws/eventbridge/rule` at version 2.5.0 and
 * `aws/eventbridge/target` at version 2.3.1.
 */
export const EventBridgeRule = eventBridgeRuleSchema
  .defineOperations({
    read: async (key) => {
      const [rule, targets] = await Promise.all([
        describeRule(key),
        listTargets(key),
      ]);
      if (!rule || !targets) {
        throw new ResourceNotFoundError("EventBridge rule was not found");
      }
      const { EventPattern } = rule;
      return {
        ...rule,
        // DescribeRule returns the bus's name, also when the key holds its
        // ARN. A key that differs from the config would replace the rule.
        EventBusName: key.EventBusName,
        EventPattern: EventPattern && compactJson(EventPattern),
        Targets: targets,
      };
    },

    // PutRule changes an existing rule instead of failing, so create
    // checks for the rule first.
    create: async (params) => {
      const key = { Name: params.Name, EventBusName: params.EventBusName };
      if (await describeRule(key)) {
        throw new ResourceAlreadyExistsError(
          `EventBridge rule "${params.Name}" already exists`,
        );
      }
      const { Targets, ...ruleConfig } = params;
      const eventBridge = eventBridgeClient();
      try {
        await eventBridge.putRule(ruleConfig);
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
      try {
        await putTargets(key, Targets);
      } catch (error) {
        // The create failed, so it leaves no rule. A rule kept without its
        // targets would match events and deliver them nowhere.
        await deleteCreatedRule(key, error);
      }
    },

    update: async (key, patch, params) => {
      // PutRule replaces the rule's settings, and removes those that the
      // request leaves out. So it is sent the whole rule, with the settings
      // that someone else has made and that the config leaves out.
      const { Targets, ...ruleConfig } = params;
      const live = await describeRule(key);
      if (!live) {
        throw new ResourceNotFoundError("EventBridge rule was not found");
      }
      const unset = unsetSettings(patch, params, live, [
        "ScheduleExpression",
        "EventPattern",
      ]);
      const eventBridge = eventBridgeClient();
      try {
        await eventBridge.putRule({
          // The config can't have these two.
          Description: live.Description,
          RoleArn: live.RoleArn,
          ...ruleConfig,
          ...unset,
        });
      } catch (error) {
        throw explainUnsetSettings(mapToStandardError(error), unset);
      }

      // PutTargets only adds or replaces targets, so any target no longer in
      // config has to be removed explicitly. The rule's current targets are
      // listed rather than taken from state, so targets added outside of
      // Notation are removed too.
      const ruleKey = {
        Name: ruleConfig.Name,
        EventBusName: ruleConfig.EventBusName,
      };
      const existingTargets = await listTargets(ruleKey);
      if (!existingTargets) {
        throw new ResourceNotFoundError("EventBridge rule was not found");
      }

      const desiredTargetIds = new Set(Targets?.map((target) => target.Id));
      const staleTargetIds = existingTargets
        .map((target) => target.Id)
        .filter((id) => !desiredTargetIds.has(id));

      // Stale targets are removed first so that swapping targets never takes
      // the rule over its target limit.
      await removeTargets(ruleKey, staleTargetIds);
      if (Targets && Targets.length > 0) await putTargets(ruleKey, Targets);
    },

    delete: async (key) => deleteRule(key),
  })
  .requireDependencies<EventBridgeRuleDependencies>()
  .deriveParams(({ config }) => {
    const { EventPattern, ScheduleExpression, Targets } = config;
    if (!EventPattern && !ScheduleExpression) {
      throw new Error(
        "An EventBridge rule needs an EventPattern or a ScheduleExpression.",
      );
    }
    if (ScheduleExpression && !isDefaultBus(config.EventBusName)) {
      throw new Error(
        `An EventBridge rule can have a ScheduleExpression only on the default event bus, and its bus is "${config.EventBusName}".`,
      );
    }
    // Typed as `{}`, because a param that deriveParams returns is removed
    // from the config type, and these params are set in config.
    const derived: {} = {
      ...(EventPattern !== undefined && {
        EventPattern: compactJson(EventPattern),
      }),
      ...(isListedDifferently(Targets) && { Targets: asListed(Targets) }),
    };
    return derived;
  });

/** Whether `bus`, a name or an ARN, is an account's default event bus. */
function isDefaultBus(bus: string): boolean {
  return bus === "default" || bus.endsWith(":event-bus/default");
}

/**
 * Whether EventBridge can list the targets in another form than the config.
 * It reads no value that can be an output ref, so that the plan of a rule
 * with one target stays exact when the target isn't known yet.
 */
function isListedDifferently(targets: Targets): boolean {
  return targets.length > 1 || targets.some((target) => target.EcsParameters);
}

/**
 * Returns the targets as ListTargetsByRule lists them: in the order of their
 * Ids, and with the defaults of an ECS target. Drift compares the two lists
 * entry by entry, so a list in another form would be put on each deploy.
 */
function asListed(targets: Targets): Targets {
  return structuredClone(targets)
    .map((target) => {
      const ecs = target.EcsParameters;
      if (!ecs) return target;
      return {
        ...target,
        EcsParameters: {
          ...ecs,
          TaskCount: ecs.TaskCount ?? 1,
          EnableECSManagedTags: ecs.EnableECSManagedTags ?? false,
          EnableExecuteCommand: ecs.EnableExecuteCommand ?? false,
        },
      };
    })
    .sort((a, b) => (a.Id < b.Id ? -1 : a.Id > b.Id ? 1 : 0));
}

/**
 * Deletes the rule, then throws. When deploy can try the create again, it
 * throws the error of PutTargets. Otherwise it throws an error that says the
 * rule was deleted.
 */
async function deleteCreatedRule(
  key: DescribeRuleInput,
  cause: unknown,
): Promise<never> {
  const message = errorMessage(cause);
  try {
    await deleteRule(key);
  } catch (error) {
    throw new ResourceCreationUnknownError(
      `The targets of EventBridge rule "${key.Name}" were not put ` +
        `(${message}), and the rule could not be deleted: ${errorMessage(error)}`,
      { cause: error },
    );
  }
  if (ResourceOperationPendingError.is(cause)) throw cause;
  throw new Error(
    `The targets of EventBridge rule "${key.Name}" were not put, so the ` +
      `rule was deleted: ${message}`,
    { cause },
  );
}

/** Reads the rule, or returns undefined when it doesn't exist. */
async function describeRule(
  key: DescribeRuleInput,
): Promise<DescribeRuleOutput | undefined> {
  const eventBridge = eventBridgeClient();
  try {
    return await eventBridge.describeRule(key);
  } catch (error) {
    const known = matchError(error, eventBridge.describeRule);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

/**
 * Lists every target of the rule, page by page, or returns undefined when
 * the rule doesn't exist.
 */
async function listTargets(
  key: DescribeRuleInput,
): Promise<ListTargetsByRuleOutput["Targets"] | undefined> {
  const eventBridge = eventBridgeClient();
  const targets: ListTargetsByRuleOutput["Targets"] = [];
  let NextToken: string | undefined;
  do {
    let page: ListTargetsByRuleOutput;
    try {
      page = await eventBridge.listTargetsByRule({
        Rule: key.Name,
        EventBusName: key.EventBusName,
        NextToken,
      });
    } catch (error) {
      const known = matchError(error, eventBridge.listTargetsByRule);
      if (known?.kind === "not found") return undefined;
      throw mapToStandardError(error, { known });
    }
    targets.push(...(page.Targets ?? []));
    NextToken = page.NextToken;
  } while (NextToken);
  return targets;
}

async function putTargets(key: DescribeRuleInput, Targets: Targets) {
  let result: PutTargetsOutput;
  try {
    result = await eventBridgeClient().putTargets({
      Rule: key.Name,
      EventBusName: key.EventBusName,
      Targets,
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
  assertNoFailedTargets("put", key.Name, result);
}

/** Removes the targets. RemoveTargets succeeds for a target that is gone. */
async function removeTargets(key: DescribeRuleInput, Ids: string[]) {
  if (Ids.length === 0) return;
  let result: RemoveTargetsOutput;
  try {
    result = await eventBridgeClient().removeTargets({
      Rule: key.Name,
      EventBusName: key.EventBusName,
      Ids,
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
  assertNoFailedTargets("remove", key.Name, result);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// DeleteRule refuses a rule that has targets, so the targets are removed
// first. DeleteRule succeeds when the rule is already gone.
async function deleteRule(key: DescribeRuleInput) {
  const targets = await listTargets(key);
  if (!targets) return;
  await removeTargets(
    key,
    targets.map((target) => target.Id),
  );
  try {
    await eventBridgeClient().deleteRule(key);
  } catch (error) {
    throw mapToStandardError(error);
  }
}

// The pattern is compared as a string, so the configured pattern and the
// pattern that is read are both put in the compact form that JSON.stringify
// writes. A pattern that is not JSON is left for AWS to reject.
function compactJson(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json));
  } catch {
    return json;
  }
}

export type EventBridgeRuleInstance = InstanceType<typeof EventBridgeRule>;
