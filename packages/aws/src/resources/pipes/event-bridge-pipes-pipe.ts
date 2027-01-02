// Checking level: standard
import { matchError } from "@notation/blueprints-core";
import type {
  CreatePipeInput,
  DescribePipeOutput,
  UpdatePipeInput,
} from "@notation/blueprints-aws-pipes";
import {
  isUnknownAfterApply,
  resource,
  type ResourceOperationContext,
} from "@notation/resource";
import * as v from "valibot";
import { orMissing, change, readOrMissing } from "src/resources/utils/calls";
import {
  onlyDeclared,
  removedMember,
} from "src/resources/utils/declared-members";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { checkCreated, createdKey } from "src/resources/utils/finish-create";
import { finishLongCreate } from "src/resources/utils/finish-long-create";
import {
  settingsOfOthers,
  withLiveMembers,
} from "src/resources/utils/live-members";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import {
  replaceTags,
  tagMap,
  tagsOfMap,
  type Tags,
} from "src/resources/utils/tags";
import { explainUnsetSettings } from "src/resources/utils/unset-settings";
import { keepContext, waiting } from "src/resources/utils/wait";
import { eventBridgePipesClient } from "./client";
import {
  enrichmentParametersValue,
  logConfigurationValue,
  sourceParametersValue,
  targetParametersValue,
  values,
  type EnrichmentParameters,
  type LogConfiguration,
  type SourceParameters,
  type TargetParameters,
} from "./pipe-values";

export type EventBridgePipesPipeKey = { Name: string };

export type EventBridgePipesPipeUpdateParams = {
  Description?: string;
  DesiredState?: (typeof values)["DesiredState"][number];
  SourceParameters?: SourceParameters;
  Enrichment?: string;
  EnrichmentParameters?: EnrichmentParameters;
  Target: string;
  TargetParameters?: TargetParameters;
  RoleArn: string;
  LogConfiguration?: LogConfiguration;
  KmsKeyIdentifier?: string;
  Tags?: Tags;
};

export type EventBridgePipesPipeCreateParams = EventBridgePipesPipeKey & {
  Source: string;
} & EventBridgePipesPipeUpdateParams;

export type EventBridgePipesPipeSchema = {
  Key: EventBridgePipesPipeKey;
  CreateParams: EventBridgePipesPipeCreateParams;
  UpdateParams: EventBridgePipesPipeUpdateParams;
  ReadResult: { Arn: string };
};

type Params = EventBridgePipesPipeUpdateParams;

const NAME = "EventBridgePipesPipe";

const optional = { propertyType: "param", presence: "optional" } as const;
const required = { propertyType: "param", presence: "required" } as const;
const arnValue = v.pipe(v.string(), v.minLength(1), v.maxLength(1600));

const eventBridgePipesPipeSchema = resource<EventBridgePipesPipeSchema>({
  type: "aws/pipes/EventBridgePipesPipe",
  provider: "@notation/aws/resources/pipes",
  deletes: "its position in the source stream",
  requireCreateResult: true,
}).defineSchema({
  /**
   * The name of the pipe.
   *
   * Constraint: 1 to 64 letters, digits, periods, hyphens and underscores.
   * Unique in the account and region.
   */
  Name: {
    ...required,
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[.\-_A-Za-z0-9]{1,64}$/,
        "Expected 1 to 64 letters, digits, periods, hyphens and underscores",
      ),
    ),
  },
  /** Constraint: up to 512 characters */
  Description: {
    ...optional,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(512)),
  },
  /**
   * Whether the pipe moves events. Pipes runs a new pipe if you leave it out,
   * and deploy then leaves the state as it is.
   */
  DesiredState: { ...optional, value: v.picklist(values.DesiredState) },
  /**
   * The ARN of an SQS queue, a DynamoDB or Kinesis stream, an MQ broker or an
   * MSK cluster, or `smk://host:port` for another Kafka cluster.
   */
  Source: { ...required, immutable: true, value: arnValue },
  /** How the pipe reads the source. A stream or a broker needs it. */
  SourceParameters: { ...optional, value: sourceParametersValue },
  /**
   * The ARN of a Lambda function, an Express state machine, an API Gateway
   * stage or an API destination. The target receives its response.
   */
  Enrichment: { ...optional, value: arnValue },
  /** What the enrichment receives. The state has a hash of header and query values. */
  EnrichmentParameters: {
    ...optional,
    sensitive: [
      { path: ["HttpParameters", "HeaderParameters", "*"] },
      { path: ["HttpParameters", "QueryStringParameters", "*"] },
    ],
    value: enrichmentParametersValue,
  },
  /** The ARN of what receives the events. Pipes doesn't check that it exists. */
  Target: { ...required, value: arnValue },
  /**
   * What the target receives. The state has a hash of header and query values,
   * and of the environment variables of an ECS task or a Batch job.
   */
  TargetParameters: {
    ...optional,
    sensitive: [
      { path: ["HttpParameters", "HeaderParameters", "*"] },
      { path: ["HttpParameters", "QueryStringParameters", "*"] },
      {
        path: [
          "EcsTaskParameters",
          "Overrides",
          "ContainerOverrides",
          "*",
          "Environment",
          "*",
          "value",
        ],
      },
      {
        path: [
          "BatchJobParameters",
          "ContainerOverrides",
          "Environment",
          "*",
          "Value",
        ],
      },
    ],
    value: targetParametersValue,
  },
  /**
   * The ARN of the role with which Pipes reads the source and calls the target.
   * It must trust `pipes.amazonaws.com`.
   */
  RoleArn: { ...required, value: arnValue },
  /** Where and what Pipes logs. */
  LogConfiguration: { ...optional, value: logConfigurationValue },
  /** The KMS key that encrypts the pipe, in place of a key of AWS. */
  KmsKeyIdentifier: {
    ...optional,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(2048)),
  },
  /**
   * The tags of the pipe.
   *
   * Constraint: up to 50 tags
   *
   * Default: `{}`.
   */
  Tags: {
    ...optional,
    default: {},
    value: v.pipe(
      v.record(
        v.pipe(v.string(), v.regex(/^(?!aws:).{1,128}$/isu)),
        v.pipe(v.string(), v.maxLength(256)),
      ),
      v.maxEntries(50),
    ),
  },
  /** The ARN of the pipe. */
  Arn: { propertyType: "computed", presence: "required", value: v.string() },
} as const);

const eventBridgePipesPipe = eventBridgePipesPipeSchema.defineOperations({
  create: async (params, context) => {
    const { Name } = params;
    if (!createdKey(context)) await createPipe(params);
    await finishLongCreate(NAME, Name, context, (current) =>
      checkPipe(Name, current),
    );
  },

  // The source stays out, because it can't change.
  read: async (key, context, params) => {
    checkCreated(NAME, key.Name);
    const live = await readPipe(key.Name);
    if (live.CurrentState === "DELETING") {
      throw waiting(`Pipes to delete the pipe ${key.Name}`, context);
    }
    return {
      ...key,
      ...observed(live, params),
      Target: live.Target,
      // Without a role, deploy takes a pipe that failed for a change. It then
      // sends the settings again, which starts the pipe if the cause is fixed.
      RoleArn: (hasFailed(live) ? null : live.RoleArn) as string,
      Tags: tagsOfMap(live.Tags),
      Arn: live.Arn,
    };
  },

  update: async ({ Name }, patch, params, state, context) =>
    keepContext(context, async () => {
      if (!context?.updated) {
        const live = await readPipe(Name);
        if ("Tags" in patch) await setTags(live, params.Tags ?? {});
        if (Object.keys(patch).every((name) => name === "Tags")) return;
        // Pipes refuses an update until the last change is done.
        if (isChanging(live)) throw waiting(`the pipe ${Name}`, context);
        await updatePipe(Name, patch, params, state, live);
      }
      await checkPipe(Name, { ...context, updated: true });
    }),

  delete: async ({ Name }, _state, context) =>
    keepContext(context, async () => {
      const live = await orMissing(readPipe(Name));
      if (!live) return;
      if (context?.deleting) {
        if (hasFailed(live)) throw failure(live);
      } else if (live.CurrentState !== "DELETING") {
        if (isChanging(live)) throw waiting(`the pipe ${Name}`, context);
        const pipes = eventBridgePipesClient();
        try {
          await pipes.deletePipe({ Name });
        } catch (error) {
          const known = matchError(error, pipes.deletePipe);
          if (known?.kind === "not found") return;
          throw mapToStandardError(error, { known });
        }
      }
      throw waiting(`Pipes to delete the pipe ${Name}`, context, {
        deleting: true,
      });
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing a pipe stops the events in between, and a new pipe doesn't continue where this one is in a stream. To change the Name or the Source, declare a second pipe with another resource ID and Name, and remove this one once the new pipe runs.";
    }
    if (!desired || isUnknownAfterApply(desired)) return undefined;
    return keptSetting(previous, desired);
  },
});

/**
 * Moves events from one source to one target, with an optional filter and
 * enrichment. Deploy waits until the pipe runs or has stopped, and fails with
 * the reason that Pipes gives if it can't. The next deploy tries such a pipe
 * again. Pipes refuses a name that is taken.
 *
 * Deploy compares only the settings that the config has. An update keeps the
 * others, also if someone else has set them.
 *
 * Follows the blueprint `aws/pipes/pipe` at version 1.0.0.
 */
export const EventBridgePipesPipe = refuseCredentials(eventBridgePipesPipe, {
  reason:
    "Pipes returns its settings as plain text, and an update needs some of them again. For a broker, set the ARN of the secret in Secrets Manager. For an API, use an EventBridge API destination, whose connection has the secret.",
});

export type EventBridgePipesPipeInstance = InstanceType<
  typeof EventBridgePipesPipe
>;

// -- State --

const isChanging = ({ CurrentState }: DescribePipeOutput) =>
  CurrentState.endsWith("ING") && CurrentState !== "RUNNING";

const hasFailed = ({ CurrentState }: DescribePipeOutput) =>
  CurrentState.endsWith("_FAILED");

const failure = ({ Name, CurrentState, StateReason }: DescribePipeOutput) =>
  new Error(
    `Pipes reports ${CurrentState} for the pipe ${Name}. ${StateReason ?? ""}`.trim(),
  );

/** Waits until Pipes has applied a change. Throws if it couldn't. */
async function checkPipe(
  Name: string,
  context: ResourceOperationContext | undefined,
): Promise<void> {
  const live = await readPipe(Name);
  if (isChanging(live)) throw waiting(`the pipe ${Name}`, context);
  if (hasFailed(live)) throw failure(live);
}

// -- Settings --

/** The members of each source that only a create takes. */
const FIXED: { [Kind in keyof SourceParameters]?: readonly string[] } = {
  KinesisStreamParameters: ["StartingPosition", "StartingPositionTimestamp"],
  DynamoDBStreamParameters: ["StartingPosition"],
  ActiveMQBrokerParameters: ["QueueName"],
  RabbitMQBrokerParameters: ["QueueName", "VirtualHost"],
  ManagedStreamingKafkaParameters: [
    "TopicName",
    "StartingPosition",
    "ConsumerGroupID",
  ],
  SelfManagedKafkaParameters: [
    "TopicName",
    "StartingPosition",
    "ConsumerGroupID",
    "AdditionalBootstrapServers",
  ],
};

const OBSERVED = [
  "Description",
  "DesiredState",
  "SourceParameters",
  "Enrichment",
  "EnrichmentParameters",
  "TargetParameters",
  "LogConfiguration",
  "KmsKeyIdentifier",
] as const;

/** The live settings that config has. One that the pipe lacks is null. */
function observed(
  live: DescribePipeOutput,
  params: Partial<Params> | undefined,
): Partial<Params> {
  const settings = Object.fromEntries(
    OBSERVED.flatMap((name) => {
      const config = params?.[name];
      return config === undefined
        ? []
        : [[name, onlyDeclared<unknown>(live[name], config) ?? null]];
    }),
  ) as Partial<Params>;
  if (settings.SourceParameters) {
    settings.SourceParameters = withFixed(
      settings.SourceParameters,
      params?.SourceParameters,
    );
  }
  return settings;
}

type Members = Record<string, unknown>;
type Groups = Record<string, Members | undefined>;

/** Takes what can't change from config, so that deploy doesn't compare it. */
function withFixed(
  live: SourceParameters,
  config: SourceParameters | undefined,
): SourceParameters {
  const result = { ...live } as Groups;
  for (const [kind, names] of Object.entries(FIXED)) {
    const wanted = (config as Groups | undefined)?.[kind];
    if (!result[kind] || !wanted) continue;
    result[kind] = { ...result[kind], ...pick(wanted, names) };
  }
  return result as SourceParameters;
}

const pick = (value: Members, names: readonly string[]): Members =>
  Object.fromEntries(
    names.flatMap((name) => (name in value ? [[name, value[name]]] : [])),
  );

const KAFKA_OR_MQ = [
  "ActiveMQBrokerParameters",
  "RabbitMQBrokerParameters",
  "ManagedStreamingKafkaParameters",
  "SelfManagedKafkaParameters",
] as const;

/** Why Pipes wouldn't make a change, although it accepts the update. */
function keptSetting(
  previous: Partial<Params>,
  desired: Params,
): string | undefined {
  if (desired.EnrichmentParameters && desired.Enrichment === undefined) {
    return "EnrichmentParameters need an Enrichment. Remove both.";
  }
  const before = previous.SourceParameters as Groups | undefined;
  const after = desired.SourceParameters as Groups | undefined;
  if (isUnknownAfterApply(after)) return undefined;
  for (const [kind, names] of Object.entries(FIXED)) {
    const [old, next] = [before?.[kind], after?.[kind]];
    if (!old || isUnknownAfterApply(next)) continue;
    const changed = names.find(
      (name) =>
        !isUnknownAfterApply(next?.[name]) &&
        JSON.stringify(old[name]) !== JSON.stringify(next?.[name]),
    );
    if (changed) {
      return `Pipes can't change SourceParameters.${kind}.${changed} of a pipe. Keep it, or declare a second pipe with another resource ID and Name.`;
    }
  }
  for (const [kind, old] of Object.entries(before ?? {})) {
    if (old?.BatchSize === undefined || isUnknownAfterApply(after?.[kind])) {
      continue;
    }
    if (after?.[kind]?.BatchSize === undefined) {
      return `Pipes keeps the BatchSize of SourceParameters.${kind} when an update leaves it out. Set the size that you want instead of removing it.`;
    }
  }
  for (const kind of KAFKA_OR_MQ) {
    const removed = removedMember(before?.[kind], after?.[kind]);
    if (removed) {
      return `It isn't known whether an update removes SourceParameters.${kind}.${removed} from a pipe. Keep it, or declare a second pipe with another resource ID and Name.`;
    }
  }
  if (
    previous.LogConfiguration?.IncludeExecutionData &&
    !isUnknownAfterApply(desired.LogConfiguration) &&
    desired.LogConfiguration?.IncludeExecutionData === undefined
  ) {
    return "Pipes keeps IncludeExecutionData when an update leaves it out, and would go on to log the content of the events. Keep it in the LogConfiguration, and set the Level to OFF to stop the logs.";
  }
  return undefined;
}

// -- Calls --

const readPipe = (Name: string) =>
  readOrMissing(NAME, () => eventBridgePipesClient().describePipe({ Name }));

async function createPipe(
  params: EventBridgePipesPipeCreateParams,
): Promise<void> {
  const { Tags, ...settings } = params;
  const request = { ...settings, Tags: tagMap(Tags) } as CreatePipeInput;
  try {
    await eventBridgePipesClient().createPipe(request);
  } catch (error) {
    const known = matchError(error);
    if (known?.kind !== "already exists") {
      throw mapToStandardCreateError(error, { known });
    }
    throw new Error(
      `Pipes already has a pipe named ${params.Name}, and Notation can't confirm that this deployment created it. An interrupted deploy can have made it. If it is yours and you don't need it, delete it and deploy again. Otherwise, choose another name.`,
      { cause: error },
    );
  }
}

async function updatePipe(
  Name: string,
  patch: object,
  params: Params,
  previous: Partial<Params>,
  live: DescribePipeOutput,
): Promise<void> {
  const others: Members = {};
  // Pipes keeps what an update leaves out, so each setting that config no
  // longer has needs a value that clears it.
  const request = {
    Name,
    RoleArn: params.RoleArn,
    DesiredState:
      params.DesiredState ?? ("DesiredState" in patch ? "RUNNING" : undefined),
    Description: changed("Description", ""),
    KmsKeyIdentifier: changed("KmsKeyIdentifier", ""),
    Enrichment: changed("Enrichment", ""),
    Target: params.Target,
  } as UpdatePipeInput;

  function changed(name: keyof Params, cleared: string) {
    return name in patch ? (params[name] ?? cleared) : undefined;
  }

  if ("SourceParameters" in patch) {
    request.SourceParameters = withoutFixed(
      groupsToSend("SourceParameters", live.SourceParameters, others, {
        previous: previous.SourceParameters,
        wanted: params.SourceParameters,
      }),
      params.SourceParameters,
    ) as UpdatePipeInput["SourceParameters"];
  }
  // Pipes refuses these parameters without an enrichment.
  if (
    params.Enrichment &&
    ("EnrichmentParameters" in patch || "Enrichment" in patch)
  ) {
    const stored = live.EnrichmentParameters;
    request.EnrichmentParameters = groupsToSend(
      "EnrichmentParameters",
      stored,
      others,
      {
        // Without an enrichment, the stored ones are from an earlier one.
        previous: live.Enrichment ? previous.EnrichmentParameters : stored,
        wanted: params.EnrichmentParameters,
      },
    );
  }
  if ("TargetParameters" in patch || "Target" in patch) {
    request.TargetParameters = groupsToSend(
      "TargetParameters",
      live.TargetParameters,
      others,
      {
        previous: previous.TargetParameters,
        wanted: params.TargetParameters,
        sameKind: kindOf(live.Target) === kindOf(params.Target),
      },
    ) as UpdatePipeInput["TargetParameters"];
  }
  if ("LogConfiguration" in patch) {
    const wanted = params.LogConfiguration;
    const logs = wanted
      ? withLiveMembers<object>(
          live.LogConfiguration,
          previous.LogConfiguration,
          wanted,
        )
      : { Level: "OFF" };
    if (wanted) {
      Object.assign(
        others,
        settingsOfOthers(logs ?? {}, wanted, "LogConfiguration"),
      );
    }
    request.LogConfiguration = logs as UpdatePipeInput["LogConfiguration"];
  }

  try {
    await eventBridgePipesClient().updatePipe(request);
  } catch (error) {
    throw explainUnsetSettings(mapToStandardError(error), others);
  }
}

/**
 * Returns the parameters of a source, an enrichment or a target. Pipes keeps a
 * member that an update leaves out, such as the `InputTemplate`, but replaces
 * each object in it as a whole. So this sends the live settings that config
 * never had, and an empty value for each member that config no longer has.
 *
 * Pipes drops the parameters of a target of another kind by itself, and
 * refuses them in the update.
 */
function groupsToSend(
  name: string,
  live: object,
  others: Members,
  {
    previous,
    wanted = {},
    sameKind = true,
  }: { previous?: object; wanted?: object; sameKind?: boolean },
): Groups {
  const sent = { ...wanted } as Groups;
  if (sameKind) {
    Object.assign(sent, withLiveMembers<object>(live, previous, wanted));
    Object.assign(others, settingsOfOthers(sent, wanted, name));
  }
  for (const member of Object.keys(previous ?? {})) {
    if (sent[member] !== undefined) continue;
    if ((live as Members)[member] === undefined) continue;
    if (member === "InputTemplate") (sent as Members)[member] = "";
    else if (sameKind) sent[member] = {};
  }
  return sent;
}

function withoutFixed(
  parameters: Groups,
  wanted: SourceParameters | undefined,
): Groups {
  return Object.fromEntries(
    Object.entries(parameters).map(([kind, members]) => {
      const fixed = FIXED[kind as keyof SourceParameters] ?? [];
      const sent = Object.fromEntries(
        Object.entries(members ?? {}).filter(([name]) => !fixed.includes(name)),
      );
      // It has one member, so a live one of another kind can't be added to it.
      const credentials = (wanted as Groups | undefined)?.[kind]?.Credentials;
      if (credentials) sent.Credentials = credentials;
      return [kind, sent];
    }),
  );
}

/** The service of a target, and for EventBridge whether it is a bus or an API. */
function kindOf(arn: string): string {
  const [, , service = "", , , ...rest] = arn.split(":");
  return service === "events"
    ? `${service}:${rest.join(":").split("/")[0]}`
    : service;
}

async function setTags(live: DescribePipeOutput, wanted: Tags): Promise<void> {
  const pipes = eventBridgePipesClient();
  const resourceArn = live.Arn;
  await change(() =>
    replaceTags(tagsOfMap(live.Tags), wanted, {
      untag: (tagKeys) => pipes.untagResource({ resourceArn, tagKeys }),
      tag: (tags) => pipes.tagResource({ resourceArn, tags }),
    }),
  );
}
