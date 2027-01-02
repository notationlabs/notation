// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeStreamSummaryOutput } from "@notation/blueprints-aws-kinesis";
import { kinesisClient } from "src/resources/kinesis/client";
import { inConfigOrder } from "src/resources/utils/config-order";
import {
  mapToCreatedError,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  replaceTags,
  tagMap,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { AwsSchema } from "src/resources/utils/types";
import { keepContext, waiting } from "src/resources/utils/wait";

const values = (
  await optionalPackage(
    "kinesis",
    () => import("@notation/blueprints-aws-kinesis/stream"),
  )
).values;

// `ALL` stands for the other values, which a read might return in its place.
const SHARD_METRICS = [
  "IncomingBytes",
  "IncomingRecords",
  "OutgoingBytes",
  "OutgoingRecords",
  "WriteProvisionedThroughputExceeded",
  "ReadProvisionedThroughputExceeded",
  "IteratorAgeMilliseconds",
] as const;

type ShardMetric = (typeof SHARD_METRICS)[number];

const DEFAULT_RETENTION_HOURS = 24;

export type KinesisStreamKey = { StreamName: string };

export type KinesisStreamUpdateParams = {
  StreamModeDetails: { StreamMode: "PROVISIONED" | "ON_DEMAND" };
  ShardCount?: number;
  RetentionPeriodHours?: number;
  EncryptionType?: "NONE" | "KMS";
  KeyId?: string;
  ShardLevelMetrics?: ShardMetric[];
  MaxRecordSizeInKiB?: number;
  RecordDistributionStrategy?: "AUTO" | "USER_PARTITION_KEY";
  Tags?: Tags;
};

export type KinesisStreamCreateParams = KinesisStreamKey &
  KinesisStreamUpdateParams;

export type KinesisStreamSchema = AwsSchema<{
  Key: KinesisStreamKey;
  CreateParams: KinesisStreamCreateParams;
  UpdateParams: KinesisStreamUpdateParams;
  ReadResult: { StreamARN: string };
}>;

const kinesisStream = resource<KinesisStreamSchema>({
  type: "aws/kinesis/KinesisStream",
  provider: "@notation/aws/resources/kinesis",
  deletes: "records",
  untested: true,
  // A stream with the name can hold someone else's records, so an interrupted
  // create never gives deploy the right to take it over or delete it.
  requireCreateResult: true,
  // The blueprint doesn't say how long a read can return an old value.
  readLag: 60,
});

const wholeNumber = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

const kinesisStreamSchema = kinesisStream.defineSchema({
  StreamName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9_.-]{1,128}$/,
        "Expected 1 to 128 letters, digits and _ . -",
      ),
    ),
  },
  StreamARN: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** With `ON_DEMAND`, AWS scales the shards. AWS allows two switches a day. */
  StreamModeDetails: {
    propertyType: "param",
    presence: "required",
    value: v.strictObject({
      StreamMode: v.picklist(values["StreamModeDetails.StreamMode"]),
    }),
  },
  /**
   * Required for `PROVISIONED`, and refused for `ON_DEMAND`. Deploy sends it
   * only when it changes in config, or when the mode becomes `PROVISIONED`.
   */
  ShardCount: {
    propertyType: "param",
    presence: "optional",
    value: wholeNumber(1),
  },
  /** How long records stay readable, from 24 to 8,760 hours. */
  RetentionPeriodHours: {
    propertyType: "param",
    presence: "optional",
    value: wholeNumber(DEFAULT_RETENTION_HOURS, 8_760),
    default: DEFAULT_RETENTION_HOURS,
  },
  /** `KMS` encrypts new records with the key in `KeyId`. */
  EncryptionType: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.EncryptionType),
    default: "NONE",
  },
  /** A KMS key. Required for `KMS`, and refused otherwise. */
  KeyId: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(2_048)),
  },
  /** The metrics to publish for each shard. AWS charges for them. */
  ShardLevelMetrics: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(v.picklist(SHARD_METRICS)),
      v.check(
        (metrics) => new Set(metrics).size === metrics.length,
        "Expected each metric once",
      ),
    ),
    default: [],
  },
  /** The largest record, from 1,024 to 10,240 KiB. */
  MaxRecordSizeInKiB: {
    propertyType: "param",
    presence: "optional",
    value: wholeNumber(1_024, 10_240),
  },
  /**
   * Only for `ON_DEMAND`, where it is `USER_PARTITION_KEY` by default. `AUTO`
   * ignores the partition keys of producers.
   */
  RecordDistributionStrategy: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.RecordDistributionStrategy),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.record(
        v.pipe(
          v.string(),
          v.regex(
            /^(?!aws:).{1,128}$/isu,
            "Expected a tag key of 1 to 128 characters that doesn't start with aws:",
          ),
        ),
        v.pipe(v.string(), v.maxLength(256)),
      ),
      v.maxEntries(50, "Expected at most 50 tags"),
    ),
    default: {},
  },
} as const);

/**
 * Untested. Replacement is disabled. A Kinesis data stream with its capacity,
 * retention, encryption, shard metrics and tags. Create fails when a stream has
 * the name, and deploy doesn't take it over. Delete also deletes the records.
 *
 * Follows the blueprints `aws/kinesis/stream` at version 1.0.0 and
 * `aws/kinesis/resource-tags` at version 1.0.0.
 */
export const KinesisStream = kinesisStreamSchema.defineOperations({
  // CreateStream can't set the retention, encryption or shard metrics, so
  // create sets them once the stream is active. `created` tells a later attempt
  // that the stream exists.
  create: async (params, context) => {
    const { StreamName } = params;
    if (!context?.created) {
      if (await findStream(StreamName)) {
        throw new Error(streamExistsMessage(StreamName));
      }
      await createStream(params);
    }
    const names = SET_AFTER_CREATE.filter((name) => params[name] !== undefined);
    try {
      await settle(
        { names, params, previous: {} },
        { ...context, created: true },
      );
    } catch (error) {
      if (ResourceOperationPendingError.is(error)) throw error;
      throw mapToCreatedError(
        new Error(
          `Deploy created the stream ${StreamName} but couldn't finish its settings: ${error instanceof Error ? error.message : String(error)} Delete the stream if it has no records that you need, fix the cause, and deploy again.`,
          { cause: error },
        ),
      );
    }
  },

  // ShardCount is left out, because AWS or a scaling tool can change it, and
  // setting it back could throttle producers. KeyId is left out, because it
  // isn't known in which form AWS returns it.
  read: async ({ StreamName }, _context, params) => {
    const live = await getStream(StreamName);
    if (live.StreamStatus === "CREATING" || live.StreamStatus === "DELETING") {
      throw new ResourceOperationPendingError(
        `Waiting for the stream ${StreamName}, which is ${live.StreamStatus}`,
        { retryAfterMs: 3_000 },
      );
    }
    const retention = live.RetentionPeriodHours ?? DEFAULT_RETENTION_HOURS;
    const wanted = knownValue(params?.RetentionPeriodHours);
    // Going back to a shorter retention would lose records, so a longer one
    // that someone else set isn't a difference.
    const keepsMore =
      params !== undefined && retention > (wanted ?? DEFAULT_RETENTION_HOURS);
    const EncryptionType = live.EncryptionType ?? "NONE";
    // Without the encryption, new records would be stored as plain text. So
    // only "NONE" in config makes the encryption of someone else a difference.
    const keepsEncryption =
      params !== undefined &&
      params.EncryptionType === undefined &&
      EncryptionType === "KMS";
    return inConfigOrder(
      {
        StreamName,
        StreamARN: live.StreamARN,
        StreamModeDetails: {
          StreamMode: modeOf(live),
        },
        ...(!keepsMore && { RetentionPeriodHours: retention }),
        ...(!keepsEncryption && { EncryptionType }),
        ShardLevelMetrics: shardMetrics(live),
        MaxRecordSizeInKiB: live.MaxRecordSizeInKiB,
        RecordDistributionStrategy: live.RecordDistributionStrategy,
        Tags: await readTags(live.StreamARN),
      },
      params,
      ["ShardLevelMetrics"],
    );
  },

  update: async ({ StreamName }, patch, params, state, context) => {
    await settle(
      {
        names: Object.keys(patch) as (keyof KinesisStreamUpdateParams)[],
        params: { ...params, StreamName },
        previous: state,
      },
      context,
    );
  },

  // Kinesis deletes an active stream, and takes a while to do it.
  delete: async ({ StreamName }, _state, context) =>
    keepContext(context, async () => {
      const live = await findStream(StreamName);
      if (!live) return;
      if (live.StreamStatus !== "ACTIVE" || context?.deleting) {
        throw waiting(
          `the stream ${StreamName}, which is ${live.StreamStatus}`,
          context,
        );
      }
      const kinesis = kinesisClient();
      try {
        // Without EnforceConsumerDeletion, Kinesis refuses to delete a stream
        // that still has registered consumers.
        await kinesis.deleteStream({ StreamName });
      } catch (error) {
        const known = matchError(error, kinesis.deleteStream);
        if (known?.kind === "not found") return;
        if (known?.kind === "refused") {
          throw new ResourceDeletionRefusedError(
            `Kinesis refused to delete the stream ${StreamName}: ${(error as Error).message} Deregister its enhanced fan-out consumers, delete its queues and channels, then try again.`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
      throw waiting(`Kinesis to delete the stream ${StreamName}`, context, {
        deleting: true,
      });
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace || !desired) return undefined;
    return (
      rejectRetentionRemoval(previous, desired) ??
      rejectEncryptionRemoval(previous, desired) ??
      rejectRecordSizeRemoval(previous, desired)
    );
  },

  deriveParams: ({ config }) => {
    checkConfig(config);
    return {};
  },
});

export type KinesisStreamInstance = InstanceType<typeof KinesisStream>;

const streamExistsMessage = (name: string) =>
  `A Kinesis stream named ${name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the stream. Check the stream and its records in Kinesis. Delete it and deploy again only if it is yours and you don't need its records.`;

const SET_AFTER_CREATE = [
  "RetentionPeriodHours",
  "EncryptionType",
  "ShardLevelMetrics",
] as const satisfies (keyof KinesisStreamUpdateParams)[];

type Stream = DescribeStreamSummaryOutput["StreamDescriptionSummary"];

// A stream from before the capacity modes has no mode.
const modeOf = (live: Stream) =>
  live.StreamModeDetails?.StreamMode ?? "PROVISIONED";

const shardMetrics = (live: Stream): ShardMetric[] => {
  const enabled = (live.EnhancedMonitoring ?? []).flatMap(
    (entry) => entry.ShardLevelMetrics ?? [],
  );
  return enabled.includes("ALL")
    ? [...SHARD_METRICS]
    : SHARD_METRICS.filter((name) => enabled.includes(name));
};

/** Returns undefined if the stream doesn't exist. */
async function findStream(StreamName: string): Promise<Stream | undefined> {
  const kinesis = kinesisClient();
  try {
    return (await kinesis.describeStreamSummary({ StreamName }))
      .StreamDescriptionSummary;
  } catch (error) {
    const known = matchError(error, kinesis.describeStreamSummary);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function getStream(StreamName: string): Promise<Stream> {
  const stream = await findStream(StreamName);
  if (stream) return stream;
  throw new ResourceNotFoundError("KinesisStream was not found");
}

async function readTags(ResourceARN: string): Promise<Tags> {
  const kinesis = kinesisClient();
  try {
    const { Tags } = await kinesis.listTagsForResource({ ResourceARN });
    return tagsOfList(Tags, "Key", "Value");
  } catch (error) {
    throw mapToStandardError(error);
  }
}

async function createStream(params: KinesisStreamCreateParams): Promise<void> {
  const { StreamName } = params;
  const kinesis = kinesisClient();
  try {
    await kinesis.createStream({
      StreamName,
      StreamModeDetails: params.StreamModeDetails,
      ShardCount: params.ShardCount,
      MaxRecordSizeInKiB: params.MaxRecordSizeInKiB,
      RecordDistributionStrategy: params.RecordDistributionStrategy,
      Tags: tagMap(params.Tags),
    });
  } catch (error) {
    const known = matchError(error, kinesis.createStream);
    // The stream wasn't there a moment ago. The SDK sends the request again
    // when an answer is lost, so this deploy may have made it.
    if (known?.code === "ResourceInUseException") {
      throw new ResourceCreationUnknownError(streamExistsMessage(StreamName), {
        cause: error,
      });
    }
    throw mapToStandardCreateError(error, { known });
  }
}

type Target = {
  /** The params to change. The others stay as they are. */
  names: readonly (keyof KinesisStreamUpdateParams)[];
  params: KinesisStreamCreateParams;
  /** What the state record holds from before the update. */
  previous: Partial<KinesisStreamCreateParams>;
};

/** A call to make. The `id` stays the same while the stream needs the call. */
type Step = { id: string; send: () => Promise<unknown> };

/**
 * Makes the next call that the stream needs, then makes deploy call the
 * operation again, until the stream matches. Kinesis takes one change at a
 * time, and only for an active stream. Reads the stream each time, so that a
 * later deploy can continue an update that stopped. The context keeps the IDs
 * of the calls that were made, because a read can still return the old value.
 */
async function settle(
  target: Target,
  context: ResourceOperationContext | undefined,
): Promise<void> {
  const { StreamName } = target.params;
  await keepContext(context, async () => {
    const live = await findStream(StreamName);
    if (!live) {
      if (context?.created) {
        throw waiting(`Kinesis to show the new stream ${StreamName}`, context);
      }
      throw new ResourceNotFoundError("KinesisStream was not found");
    }
    if (live.StreamStatus === "DELETING") {
      throw new Error(
        `The stream ${StreamName} can't be changed, because Kinesis is deleting it.`,
      );
    }
    if (live.StreamStatus !== "ACTIVE") {
      throw waiting(
        `the stream ${StreamName}, which is ${live.StreamStatus}`,
        context,
      );
    }
    const sent = (context?.sent as string[] | undefined) ?? [];
    const step = nextStep(target, live, sent);
    if (!step) {
      if (target.names.includes("Tags")) {
        await writeTags(live.StreamARN, target.params.Tags ?? {});
      }
      return;
    }
    if (sent.includes(step.id)) {
      throw waiting(`Kinesis to change ${step.id} of ${StreamName}`, context);
    }
    try {
      await step.send();
    } catch (error) {
      throw mapToStandardError(error);
    }
    throw waiting(
      `Kinesis to change ${step.id} of ${StreamName}`,
      { ...context, waits: 0 },
      { sent: [...sent, step.id] },
    );
  });
}

async function writeTags(ResourceARN: string, wanted: Tags): Promise<void> {
  const kinesis = kinesisClient();
  const current = await readTags(ResourceARN);
  try {
    await replaceTags(current, wanted, {
      untag: (TagKeys) => kinesis.untagResource({ ResourceARN, TagKeys }),
      tag: (Tags) => kinesis.tagResource({ ResourceARN, Tags }),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/** The mode comes first, because the shards and the distribution depend on it. */
const nextStep = (
  target: Target,
  live: Stream,
  sent: readonly string[],
): Step | undefined =>
  nextCapacityStep(target, live) ??
  nextRetentionStep(target, live) ??
  nextEncryptionStep(target, live, sent) ??
  nextMetricsStep(target, live) ??
  nextRecordStep(target, live);

function nextCapacityStep(
  { names, params }: Target,
  live: Stream,
): Step | undefined {
  const { StreamName, StreamModeDetails, ShardCount } = params;
  const kinesis = kinesisClient();
  const changesMode = names.includes("StreamModeDetails");
  if (changesMode && modeOf(live) !== StreamModeDetails.StreamMode) {
    return {
      id: "StreamModeDetails",
      send: () =>
        kinesis.updateStreamMode({
          StreamARN: live.StreamARN,
          StreamModeDetails,
        }),
    };
  }
  if (
    StreamModeDetails.StreamMode === "PROVISIONED" &&
    ShardCount !== undefined &&
    (changesMode || names.includes("ShardCount")) &&
    live.OpenShardCount !== ShardCount
  ) {
    return {
      id: "ShardCount",
      send: () =>
        kinesis.updateShardCount({
          StreamName,
          TargetShardCount: ShardCount,
          ScalingType: "UNIFORM_SCALING",
        }),
    };
  }
  return undefined;
}

function nextRetentionStep(
  { names, params, previous }: Target,
  live: Stream,
): Step | undefined {
  if (!names.includes("RetentionPeriodHours")) return undefined;
  const { StreamName } = params;
  const RetentionPeriodHours =
    params.RetentionPeriodHours ?? DEFAULT_RETENTION_HOURS;
  const current = live.RetentionPeriodHours ?? DEFAULT_RETENTION_HOURS;
  const before = previous.RetentionPeriodHours ?? DEFAULT_RETENTION_HOURS;
  const kinesis = kinesisClient();
  const id = "RetentionPeriodHours";
  if (current < RetentionPeriodHours) {
    return {
      id,
      send: () =>
        kinesis.increaseStreamRetentionPeriod({
          StreamName,
          RetentionPeriodHours,
        }),
    };
  }
  // A shorter retention loses records, so only a lower value in config asks for
  // it. Otherwise someone else set the longer one.
  if (current > RetentionPeriodHours && RetentionPeriodHours < before) {
    return {
      id,
      send: () =>
        kinesis.decreaseStreamRetentionPeriod({
          StreamName,
          RetentionPeriodHours,
        }),
    };
  }
  return undefined;
}

/**
 * Sends a new key once, because a read can return it in another form. Only
 * "NONE" in config stops the encryption. A stop sends the key that the stream
 * has, which Kinesis requires.
 */
function nextEncryptionStep(
  { names, params }: Target,
  live: Stream,
  sent: readonly string[],
): Step | undefined {
  const { StreamName, EncryptionType, KeyId } = params;
  const changesKey = names.includes("KeyId") && !sent.includes("KeyId");
  if (!names.includes("EncryptionType") && !changesKey) return undefined;
  const kinesis = kinesisClient();
  const encrypted = live.EncryptionType === "KMS";
  if (EncryptionType === "KMS") {
    if (encrypted && !changesKey) return undefined;
    return {
      id: names.includes("KeyId") ? "KeyId" : "EncryptionType",
      send: () =>
        kinesis.startStreamEncryption({
          StreamName,
          EncryptionType: "KMS",
          KeyId: KeyId!,
        }),
    };
  }
  if (!encrypted || EncryptionType !== "NONE") return undefined;
  return {
    id: "EncryptionType",
    send: () =>
      kinesis.stopStreamEncryption({
        StreamName,
        EncryptionType: "KMS",
        KeyId: live.KeyId!,
      }),
  };
}

function nextMetricsStep(
  { names, params }: Target,
  live: Stream,
): Step | undefined {
  if (!names.includes("ShardLevelMetrics")) return undefined;
  const { StreamName, ShardLevelMetrics: wanted = [] } = params;
  const current = shardMetrics(live);
  const kinesis = kinesisClient();
  const added = wanted.filter((name) => !current.includes(name));
  if (added.length > 0) {
    return {
      id: "ShardLevelMetrics",
      send: () =>
        kinesis.enableEnhancedMonitoring({
          StreamName,
          ShardLevelMetrics: added,
        }),
    };
  }
  const removed = current.filter((name) => !wanted.includes(name));
  if (removed.length === 0) return undefined;
  return {
    id: "removed ShardLevelMetrics",
    send: () =>
      kinesis.disableEnhancedMonitoring({
        StreamName,
        ShardLevelMetrics: removed,
      }),
  };
}

function nextRecordStep(
  { names, params }: Target,
  live: Stream,
): Step | undefined {
  const { MaxRecordSizeInKiB, StreamModeDetails } = params;
  const RecordDistributionStrategy =
    params.RecordDistributionStrategy ?? "USER_PARTITION_KEY";
  const { StreamARN } = live;
  const kinesis = kinesisClient();
  if (
    names.includes("MaxRecordSizeInKiB") &&
    MaxRecordSizeInKiB !== undefined &&
    live.MaxRecordSizeInKiB !== MaxRecordSizeInKiB
  ) {
    return {
      id: "MaxRecordSizeInKiB",
      send: () =>
        kinesis.updateMaxRecordSize({ StreamARN, MaxRecordSizeInKiB }),
    };
  }
  if (
    names.includes("RecordDistributionStrategy") &&
    StreamModeDetails.StreamMode === "ON_DEMAND" &&
    live.RecordDistributionStrategy !== RecordDistributionStrategy
  ) {
    return {
      id: "RecordDistributionStrategy",
      send: () =>
        kinesis.updateStreamRecordDistributionStrategy({
          StreamARN,
          RecordDistributionStrategy,
        }),
    };
  }
  return undefined;
}

type Config = Partial<KinesisStreamCreateParams>;

/** The value, or undefined while plan doesn't know it. */
const knownValue = <T>(value: T | undefined): T | undefined =>
  isUnknownAfterApply(value) ? undefined : value;

/** A shorter retention loses records, so config has to ask for it. */
function rejectRetentionRemoval(
  { RetentionPeriodHours: before = DEFAULT_RETENTION_HOURS }: Config,
  desired: Config,
): string | undefined {
  return before > DEFAULT_RETENTION_HOURS &&
    desired.RetentionPeriodHours === undefined
    ? `RetentionPeriodHours can't be removed while it is ${before}, because Kinesis would then lose the records that are older than ${DEFAULT_RETENTION_HOURS} hours. To lose them, set it to ${DEFAULT_RETENTION_HOURS}.`
    : undefined;
}

/** New records would no longer be encrypted, so config has to ask for it. */
function rejectEncryptionRemoval(
  previous: Config,
  desired: Config,
): string | undefined {
  return previous.EncryptionType === "KMS" &&
    desired.EncryptionType === undefined
    ? 'EncryptionType can\'t be removed while it is "KMS". To stop the encryption of new records, set it to "NONE".'
    : undefined;
}

/** The blueprint doesn't say which size a stream has without the setting. */
const rejectRecordSizeRemoval = (
  previous: Config,
  desired: Config,
): string | undefined =>
  previous.MaxRecordSizeInKiB !== undefined &&
  desired.MaxRecordSizeInKiB === undefined
    ? "MaxRecordSizeInKiB can't be removed once it is set. Set it to the value that you want."
    : undefined;

/**
 * Whether the config sets the param. Doesn't read it, because its value can
 * come from an output that plan doesn't know yet.
 */
function isSet(config: Config, name: keyof Config): boolean {
  const property = Object.getOwnPropertyDescriptor(config, name);
  return Boolean(property?.get) || property?.value !== undefined;
}

/** Refuses at plan what Kinesis would refuse partway through an update. */
function checkConfig(config: Config): void {
  const provisioned = config.StreamModeDetails?.StreamMode === "PROVISIONED";
  if (provisioned !== isSet(config, "ShardCount")) {
    throw new Error(
      provisioned
        ? "A PROVISIONED stream needs ShardCount."
        : "ShardCount is only for a PROVISIONED stream. AWS scales an ON_DEMAND stream.",
    );
  }
  if (provisioned && isSet(config, "RecordDistributionStrategy")) {
    throw new Error(
      "RecordDistributionStrategy is only for an ON_DEMAND stream.",
    );
  }
  const encrypted = config.EncryptionType === "KMS";
  if (encrypted !== isSet(config, "KeyId")) {
    throw new Error(
      encrypted
        ? "EncryptionType KMS needs KeyId, such as alias/aws/kinesis."
        : 'KeyId needs EncryptionType: "KMS".',
    );
  }
}
