// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  DescribeAlarmsOutput,
  PutMetricAlarmInput,
} from "@notation/blueprints-aws-cloudwatch";
import { cloudWatchClient } from "src/resources/cloudwatch/client";
import { inConfigOrder } from "src/resources/utils/config-order";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  replaceTags,
  tagList,
  tagsOfList,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { AwsSchema } from "src/resources/utils/types";

const values = (
  await optionalPackage(
    "cloudwatch",
    () => import("@notation/blueprints-aws-cloudwatch/alarm"),
  )
).values;

const wholeNumber = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));
const text = (max: number) =>
  v.pipe(v.string(), v.minLength(1), v.maxLength(max));
const namespace = v.pipe(
  v.string(),
  v.regex(
    /^[^:].{0,254}$/s,
    "Expected 1 to 255 characters that don't start with a colon",
  ),
);

const actions = v.pipe(v.array(text(1_024)), v.maxLength(5));
const dimensions = v.pipe(
  v.array(v.strictObject({ Name: text(255), Value: text(1_024) })),
  v.maxLength(30),
);

const metrics = v.pipe(
  v.array(
    v.strictObject({
      /** The name of this entry, which expressions use. */
      Id: text(255),
      /** A metric. Leave it out if the entry has an `Expression`. */
      MetricStat: v.optional(
        v.strictObject({
          Metric: v.strictObject({
            Namespace: v.optional(namespace),
            MetricName: v.optional(text(255)),
            // CloudWatch returns an empty list for none, so config can't.
            Dimensions: v.optional(
              v.pipe(
                dimensions,
                v.minLength(1, "Leave out Dimensions for none"),
              ),
            ),
          }),
          Period: wholeNumber(1),
          Stat: v.pipe(v.string(), v.minLength(1)),
          Unit: v.optional(v.picklist(values["Metrics[].MetricStat.Unit"])),
        }),
      ),
      /** A metric math expression or a Metrics Insights query. */
      Expression: v.optional(text(2_048)),
      Label: v.optional(v.string()),
      /** Whether the alarm watches this entry. Only one entry can have `true`. */
      ReturnData: v.optional(v.boolean()),
      Period: v.optional(wholeNumber(1)),
      /** The account of the metric, if it's another one. */
      AccountId: v.optional(text(255)),
    }),
  ),
  v.minLength(1),
);

const evaluationWindow = v.union([
  v.strictObject({
    WallClockWindow: v.strictObject({ Timezone: v.optional(text(50)) }),
  }),
  v.strictObject({ SlidingWindow: v.strictObject({}) }),
]);

const evaluationCriteria = v.strictObject({
  PromQLCriteria: v.strictObject({
    Query: text(10_000),
    PendingPeriod: v.optional(wholeNumber(0, 86_400)),
    RecoveryPeriod: v.optional(wholeNumber(0, 86_400)),
  }),
});

const warmUpConfiguration = v.strictObject({
  WarmUpPeriodDurationInMinutes: wholeNumber(1, 2_880),
  OnlyStartEvaluatingAfterWarmUpPeriodEnds: v.optional(v.boolean()),
});

const tagKeys = v.pipe(v.array(text(128)), v.minLength(1), v.maxLength(50));
const actionConfiguration = v.strictObject({
  AlarmTagsPropagation: v.strictObject({
    Enabled: v.boolean(),
    IncludedTagKeys: v.optional(tagKeys),
    ExcludedTagKeys: v.optional(tagKeys),
  }),
});

type Values = typeof values;
type Statistic = Values["Statistic"][number];
type Unit = Values["Unit"][number];

export type CloudWatchMetricAlarmKey = { AlarmName: string };

/** `null` means that the alarm doesn't have the setting, as without the param. */
export type CloudWatchMetricAlarmUpdateParams = {
  AlarmDescription?: string;
  ActionsEnabled?: boolean;
  OKActions?: string[];
  AlarmActions?: string[];
  InsufficientDataActions?: string[];
  MetricName?: string | null;
  Namespace?: string | null;
  Statistic?: Statistic | null;
  ExtendedStatistic?: string | null;
  Dimensions?: { Name: string; Value: string }[];
  Period?: number | null;
  Unit?: Unit | null;
  EvaluationPeriods?: number | null;
  DatapointsToAlarm?: number | null;
  Threshold?: number | null;
  ComparisonOperator?: Values["ComparisonOperator"][number] | null;
  TreatMissingData?: Values["TreatMissingData"][number];
  EvaluateLowSampleCountPercentile?:
    Values["EvaluateLowSampleCountPercentile"][number] | null;
  Metrics?: v.InferOutput<typeof metrics> | null;
  ThresholdMetricId?: string | null;
  EvaluationWindow?: v.InferOutput<typeof evaluationWindow> | null;
  WarmUpConfiguration?: v.InferOutput<typeof warmUpConfiguration> | null;
  EvaluationCriteria?: v.InferOutput<typeof evaluationCriteria> | null;
  EvaluationInterval?: number | null;
  ActionConfiguration?: v.InferOutput<typeof actionConfiguration> | null;
  Tags?: Tags;
};

export type CloudWatchMetricAlarmCreateParams = CloudWatchMetricAlarmKey &
  CloudWatchMetricAlarmUpdateParams;

export type CloudWatchMetricAlarmSchema = AwsSchema<{
  Key: CloudWatchMetricAlarmKey;
  CreateParams: CloudWatchMetricAlarmCreateParams;
  UpdateParams: CloudWatchMetricAlarmUpdateParams;
  ReadResult: { AlarmArn: string };
}>;

const cloudWatchMetricAlarm = resource<CloudWatchMetricAlarmSchema>({
  type: "aws/cloudwatch/CloudWatchMetricAlarm",
  provider: "@notation/aws/resources/cloudwatch",
  deletes: false,
  // PutMetricAlarm overwrites an alarm that exists.
  requireCreateResult: true,
  // Only a new name replaces an alarm, so both can exist.
  replaceCreatesFirst: true,
  readLagsCreate: true,
});

/** A setting that an alarm only has if config sets it. */
const setting = <const T extends v.GenericSchema>(value: T) =>
  ({
    propertyType: "param",
    presence: "optional",
    value: v.nullable(value),
    default: null,
  }) as const;

const actionList = {
  propertyType: "param",
  presence: "optional",
  value: actions,
  default: [] as string[],
} as const;

const cloudWatchMetricAlarmSchema = cloudWatchMetricAlarm.defineSchema({
  AlarmName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[^\x00-\x1f\x7f]{1,255}$/,
        "Expected 1 to 255 characters without control characters",
      ),
    ),
  },
  AlarmArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  AlarmDescription: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.maxLength(1_024)),
    default: "",
  },
  /** Whether the alarm runs its actions when its state changes. */
  ActionsEnabled: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
    default: true,
  },
  /** The ARNs of what to run when the state becomes `OK`, such as a topic. */
  OKActions: actionList,
  /** The ARNs of what to run when the state becomes `ALARM`, such as a topic. */
  AlarmActions: actionList,
  /** The ARNs of what to run when the state becomes `INSUFFICIENT_DATA`. */
  InsufficientDataActions: actionList,
  /** The metric to watch. Use `Metrics` for an expression. */
  MetricName: setting(text(255)),
  Namespace: setting(namespace),
  Statistic: setting(v.picklist(values.Statistic)),
  /** A percentile or trimmed statistic, such as `p99`. */
  ExtendedStatistic: setting(v.pipe(v.string(), v.minLength(1))),
  Dimensions: {
    propertyType: "param",
    presence: "optional",
    value: dimensions,
    default: [],
  },
  /** Seconds that each data point covers. */
  Period: setting(wholeNumber(1)),
  Unit: setting(v.picklist(values.Unit)),
  /** How many of the newest data points the alarm looks at. */
  EvaluationPeriods: setting(wholeNumber(1)),
  /** How many of those must breach the threshold. By default, all. */
  DatapointsToAlarm: setting(wholeNumber(1)),
  Threshold: setting(v.pipe(v.number(), v.finite())),
  ComparisonOperator: setting(v.picklist(values.ComparisonOperator)),
  TreatMissingData: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.TreatMissingData),
    default: "missing",
  },
  EvaluateLowSampleCountPercentile: setting(
    v.picklist(values.EvaluateLowSampleCountPercentile),
  ),
  /** Metrics and the expressions that combine them. */
  Metrics: setting(metrics),
  /** The `Id` of the `ANOMALY_DETECTION_BAND` expression in `Metrics`. */
  ThresholdMetricId: setting(text(255)),
  EvaluationWindow: setting(evaluationWindow),
  /** A time after a create or an update in which the alarm can wait. */
  WarmUpConfiguration: setting(warmUpConfiguration),
  /** A PromQL query to watch in place of a metric. */
  EvaluationCriteria: setting(evaluationCriteria),
  /** Seconds between two evaluations. */
  EvaluationInterval: setting(wholeNumber(10, 3_600)),
  /** Which tags of the alarm its notifications contain. */
  ActionConfiguration: setting(actionConfiguration),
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
 * A CloudWatch alarm that watches a metric, a metric math expression or a
 * PromQL query, and runs actions when its state changes. Deploy reads the alarm
 * before it creates it, and refuses a name that any alarm has. If someone else
 * creates a metric alarm with the name between the read and the create, deploy
 * overwrites it.
 *
 * Follows the blueprints `aws/cloudwatch/alarm` at version 1.0.1 and
 * `aws/cloudwatch/tags` at version 1.0.0.
 */
export const CloudWatchMetricAlarm =
  cloudWatchMetricAlarmSchema.defineOperations({
    create: async (params) => {
      const { AlarmName } = params;
      if (await findAlarm(AlarmName)) {
        throw new Error(
          `A CloudWatch alarm named ${AlarmName} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the alarm. Check it in CloudWatch. Delete it and deploy again only if it is yours.`,
        );
      }
      try {
        await cloudWatchClient().putMetricAlarm({
          ...putRequest(AlarmName, params),
          Tags: tagList(params.Tags, "Key", "Value"),
        });
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    read: async ({ AlarmName }, _context, params) => {
      const alarm = await getAlarm(AlarmName);
      const AlarmArn = tagTarget(alarm.AlarmArn, "AlarmArn");
      const live = {
        AlarmDescription: alarm.AlarmDescription ?? "",
        ActionsEnabled: alarm.ActionsEnabled,
        OKActions: alarm.OKActions ?? [],
        AlarmActions: alarm.AlarmActions ?? [],
        InsufficientDataActions: alarm.InsufficientDataActions ?? [],
        MetricName: alarm.MetricName ?? null,
        Namespace: alarm.Namespace ?? null,
        Statistic: alarm.Statistic ?? null,
        ExtendedStatistic: alarm.ExtendedStatistic ?? null,
        Dimensions: alarm.Dimensions ?? [],
        Period: alarm.Period ?? null,
        Unit: alarm.Unit ?? null,
        EvaluationPeriods: alarm.EvaluationPeriods ?? null,
        DatapointsToAlarm: alarm.DatapointsToAlarm ?? null,
        Threshold: alarm.Threshold ?? null,
        ComparisonOperator: alarm.ComparisonOperator ?? null,
        TreatMissingData: alarm.TreatMissingData ?? "missing",
        EvaluateLowSampleCountPercentile:
          alarm.EvaluateLowSampleCountPercentile ?? null,
        Metrics: toMetrics(alarm.Metrics),
        ThresholdMetricId: alarm.ThresholdMetricId ?? null,
        EvaluationWindow: alarm.EvaluationWindow ?? null,
        WarmUpConfiguration: alarm.WarmUpConfiguration ?? null,
        EvaluationCriteria: alarm.EvaluationCriteria ?? null,
        EvaluationInterval: alarm.EvaluationInterval ?? null,
        ActionConfiguration: alarm.ActionConfiguration ?? null,
        Tags: await readTags(AlarmArn),
      } as Required<CloudWatchMetricAlarmUpdateParams>;
      return {
        AlarmName,
        AlarmArn,
        ...inConfigOrder(observed(live, params), params, [
          "OKActions",
          "AlarmActions",
          "InsufficientDataActions",
        ]),
      };
    },

    // Reads the alarm first, because a put would create a missing one, and
    // might change an alarm of another kind.
    update: async ({ AlarmName }, patch, params) => {
      const cloudWatch = cloudWatchClient();
      const alarm = await getAlarm(AlarmName);
      // A put replaces every setting except the tags.
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        try {
          await cloudWatch.putMetricAlarm(putRequest(AlarmName, params));
        } catch (error) {
          throw mapToStandardError(error);
        }
      }
      if (!("Tags" in patch)) return;
      const ResourceARN = tagTarget(alarm.AlarmArn, "AlarmArn");
      const current = await readTags(ResourceARN);
      try {
        await replaceTags(current, params.Tags ?? {}, {
          untag: (TagKeys) =>
            cloudWatch.untagResource({ ResourceARN, TagKeys }),
          tag: (tags) =>
            cloudWatch.tagResource({
              ResourceARN,
              Tags: tagList(tags, "Key", "Value")!,
            }),
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    // Reads the alarm first, because DeleteAlarms takes a name of any kind.
    delete: async ({ AlarmName }) => {
      if (!(await findAlarm(AlarmName))) return;
      const cloudWatch = cloudWatchClient();
      try {
        await cloudWatch.deleteAlarms({ AlarmNames: [AlarmName] });
      } catch (error) {
        const known = matchError(error, cloudWatch.deleteAlarms);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  });

export type CloudWatchMetricAlarmInstance = InstanceType<
  typeof CloudWatchMetricAlarm
>;

type Alarm = NonNullable<DescribeAlarmsOutput["MetricAlarms"]>[number];

/**
 * Returns undefined if no alarm has the name. Throws if an alarm of another
 * kind has it, because the kinds share their names.
 */
async function findAlarm(AlarmName: string): Promise<Alarm | undefined> {
  try {
    return await findEntry(
      async (NextToken) => {
        const page = await cloudWatchClient().describeAlarms({
          AlarmNames: [AlarmName],
          // Without the types, CloudWatch returns only metric alarms.
          AlarmTypes: ["MetricAlarm", "CompositeAlarm", "LogAlarm"],
          NextToken,
        });
        return {
          entries: page.MetricAlarms,
          next: page.NextToken,
          others: [
            ...(page.CompositeAlarms ?? []),
            ...(page.LogAlarms ?? []),
          ].map((entry) => [entry.AlarmName]),
        };
      },
      (entry) => [entry.AlarmName],
      [AlarmName],
    );
  } catch (error) {
    throw mapToStandardError(error);
  }
}

async function getAlarm(AlarmName: string): Promise<Alarm> {
  const alarm = await findAlarm(AlarmName);
  if (alarm) return alarm;
  throw new ResourceNotFoundError("CloudWatchMetricAlarm was not found");
}

async function readTags(ResourceARN: string): Promise<Tags> {
  try {
    const { Tags } = await cloudWatchClient().listTagsForResource({
      ResourceARN,
    });
    return tagsOfList(Tags, "Key", "Value");
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/**
 * CloudWatch adds an empty list of dimensions to a metric without any. The
 * blueprint has no fields for an entry that is read, so this uses config's.
 */
const toMetrics = (live: Alarm["Metrics"]) =>
  live?.length
    ? (live as v.InferOutput<typeof metrics>).map((entry) => {
        if (!entry.MetricStat) return entry;
        const { Dimensions, ...Metric } = entry.MetricStat.Metric;
        return {
          ...entry,
          MetricStat: {
            ...entry.MetricStat,
            Metric: Dimensions?.length ? { ...Metric, Dimensions } : Metric,
          },
        };
      })
    : null;

/**
 * Leaves out what config doesn't set for a PromQL alarm. It isn't known which
 * settings CloudWatch fills in for one, and deploy would try to remove them.
 */
function observed<T extends object>(
  live: T,
  params: Partial<CloudWatchMetricAlarmCreateParams> | undefined,
): T {
  if (!params?.EvaluationCriteria) return live;
  return Object.fromEntries(
    Object.entries(live).filter(
      ([name]) => params[name as keyof typeof params] != null,
    ),
  ) as T;
}

/** Leaves out every setting without a value, which removes it. */
function putRequest(
  AlarmName: string,
  { Tags: _, ...params }: CloudWatchMetricAlarmUpdateParams,
): PutMetricAlarmInput {
  const settings = Object.entries(params).filter(([, value]) => value != null);
  return {
    ...Object.fromEntries(settings),
    AlarmName,
  } as PutMetricAlarmInput;
}
