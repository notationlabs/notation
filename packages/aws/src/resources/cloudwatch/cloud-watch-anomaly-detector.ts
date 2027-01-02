// Checking level: untested
import * as v from "valibot";
import {
  isPlainObject,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type {
  DescribeAnomalyDetectorsInput,
  DescribeAnomalyDetectorsOutput,
  PutAnomalyDetectorInput,
} from "@notation/blueprints-aws-cloudwatch";
import { removedMember } from "src/resources/utils/declared-members";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { isSet } from "src/resources/utils/is-set";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import { cloudWatchClient } from "./client";

const values = (
  await optionalPackage(
    "cloudwatch",
    () => import("@notation/blueprints-aws-cloudwatch/anomaly-detector"),
  )
).values;

const text = (max: number) =>
  v.pipe(v.string(), v.minLength(1), v.maxLength(max));
const seconds = v.pipe(v.number(), v.integer(), v.minValue(1));
const dimensions = v.pipe(
  v.array(v.strictObject({ Name: text(255), Value: text(1_024) })),
  v.maxLength(30),
);
/** State holds no `Date`, so a time is text, without fractions of a second. */
const time = v.pipe(
  v.string(),
  v.regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
    "Expected a time in UTC such as 2027-01-31T00:00:00Z",
  ),
  v.check((value) => !Number.isNaN(Date.parse(value)), "Expected a real date"),
);

const singleMetric = v.strictObject({
  /** The account of the metric, if it isn't this one. */
  AccountId: v.optional(text(255)),
  Namespace: text(255),
  MetricName: text(255),
  Dimensions: v.optional(dimensions),
  /** Such as `Average` or `p90`. */
  Stat: text(50),
});
const metricMath = v.strictObject({
  MetricDataQueries: v.pipe(
    v.array(
      v.strictObject({
        Id: text(255),
        MetricStat: v.optional(
          v.strictObject({
            Metric: v.strictObject({
              Namespace: v.optional(text(255)),
              MetricName: v.optional(text(255)),
              Dimensions: v.optional(dimensions),
            }),
            Period: seconds,
            Stat: v.string(),
            Unit: v.optional(
              v.picklist(
                values[
                  "MetricMathAnomalyDetector.MetricDataQueries[].MetricStat.Unit"
                ],
              ),
            ),
          }),
        ),
        Expression: v.optional(text(2_048)),
        Label: v.optional(v.string()),
        /** True for the one query that the model learns. */
        ReturnData: v.optional(v.boolean()),
        Period: v.optional(seconds),
        AccountId: v.optional(text(255)),
      }),
    ),
    v.minLength(1),
  ),
});
const configuration = v.strictObject({
  /** The times that the model ignores, such as an outage. */
  ExcludedTimeRanges: v.optional(
    v.pipe(
      v.array(v.strictObject({ StartTime: time, EndTime: time })),
      v.maxLength(10),
    ),
  ),
  MetricTimezone: v.optional(v.pipe(v.string(), v.maxLength(50))),
  AdaptationSpeed: v.optional(
    v.picklist(values["Configuration.AdaptationSpeed"]),
  ),
  OutlierFilteringStrength: v.optional(
    v.picklist(values["Configuration.OutlierFilteringStrength"]),
  ),
});
const characteristics = v.strictObject({
  /** Whether spikes that come back regularly are normal. */
  PeriodicSpikes: v.optional(v.boolean()),
});

export type CloudWatchAnomalyDetectorKey = { AnomalyDetectorId: string };

export type CloudWatchAnomalyDetectorUpdateParams = {
  Configuration?: v.InferOutput<typeof configuration>;
  MetricCharacteristics?: v.InferOutput<typeof characteristics>;
};

export type CloudWatchAnomalyDetectorCreateParams =
  CloudWatchAnomalyDetectorUpdateParams & {
    SingleMetricAnomalyDetector?: v.InferOutput<typeof singleMetric>;
    MetricMathAnomalyDetector?: v.InferOutput<typeof metricMath>;
  };

export type CloudWatchAnomalyDetectorSchema = {
  Key: CloudWatchAnomalyDetectorKey;
  CreateParams: CloudWatchAnomalyDetectorCreateParams;
  UpdateParams: CloudWatchAnomalyDetectorUpdateParams;
  ReadResult: {};
};

const cloudWatchAnomalyDetector = resource<CloudWatchAnomalyDetectorSchema>({
  type: "aws/cloudwatch/CloudWatchAnomalyDetector",
  provider: "@notation/aws/resources/cloudwatch",
  deletes: "trained model",
  untested: true,
  // The blueprint doesn't say how soon a list has a new detector.
  readLagsCreate: true,
});

const cloudWatchAnomalyDetectorSchema = cloudWatchAnomalyDetector.defineSchema({
  AnomalyDetectorId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The metric that the model learns. */
  SingleMetricAnomalyDetector: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: singleMetric,
  },
  /** The expression that the model learns, in place of a single metric. */
  MetricMathAnomalyDetector: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: metricMath,
  },
  /** How CloudWatch trains the model. */
  Configuration: {
    propertyType: "param",
    presence: "optional",
    value: configuration,
  },
  MetricCharacteristics: {
    propertyType: "param",
    presence: "optional",
    value: characteristics,
  },
} as const);

const SETTINGS = ["Configuration", "MetricCharacteristics"] as const;

/**
 * Untested. Replacement is disabled. A model of the expected values of a metric
 * or a metric math expression. Create fails when a detector might have the same
 * metric or expression, because CloudWatch would change that one. CloudWatch
 * also makes a detector for an alarm that needs one.
 *
 * Follows the blueprint `aws/cloudwatch/anomaly-detector` at version 1.0.0.
 */
export const CloudWatchAnomalyDetector =
  cloudWatchAnomalyDetectorSchema.defineOperations({
    create: async (params) => {
      const existing = await findSameSubject(params);
      if (existing) {
        throw new Error(
          `CloudWatch already has the anomaly detector ${existing} for this metric or expression, and Notation can't confirm that this deployment created it. An alarm on an anomaly detection band makes one too, and so can an interrupted deploy. Delete it in CloudWatch if you don't need its model, and deploy again.`,
        );
      }
      const cloudWatch = cloudWatchClient();
      try {
        const { AnomalyDetectorId } = await cloudWatch.putAnomalyDetector(
          putRequest(params, params),
        );
        if (!AnomalyDetectorId) {
          throw new Error(
            "CloudWatch returned no ID for the anomaly detector. Check the detectors in CloudWatch before you deploy again.",
          );
        }
        return { AnomalyDetectorId };
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    // The metric and the expression are left out, because they can't change.
    read: async ({ AnomalyDetectorId }, _context, params) => ({
      AnomalyDetectorId,
      ...observedSettings(
        SETTINGS,
        settingsOf(await readDetector(AnomalyDetectorId)),
        params,
      ),
    }),

    // CloudWatch finds the detector by its metric or expression. It isn't
    // documented what happens to a setting that the request leaves out, so this
    // also sends what someone else has set.
    update: async ({ AnomalyDetectorId }, _patch, params) => {
      const live = settingsOf(await readDetector(AnomalyDetectorId));
      const cloudWatch = cloudWatchClient();
      let changed: string | undefined;
      try {
        ({ AnomalyDetectorId: changed } = await cloudWatch.putAnomalyDetector(
          putRequest(params, settingsToSend(SETTINGS, live, {}, params)),
        ));
      } catch (error) {
        throw mapToStandardError(error);
      }
      if (changed && changed !== AnomalyDetectorId) {
        throw new Error(
          `CloudWatch changed the anomaly detector ${changed} instead of ${AnomalyDetectorId}, so someone else has probably deleted that one. Check both in CloudWatch before you deploy again.`,
        );
      }
    },

    delete: async ({ AnomalyDetectorId }) => {
      const cloudWatch = cloudWatchClient();
      try {
        await cloudWatch.deleteAnomalyDetector({ AnomalyDetectorId });
      } catch (error) {
        const known = matchError(error, cloudWatch.deleteAnomalyDetector);
        if (
          known?.kind === "not found" ||
          errorMetadata(error)?.code === "ResourceNotFoundException"
        ) {
          return;
        }
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace || !desired) return undefined;
      const removed = removedMember(
        Object.fromEntries(SETTINGS.map((name) => [name, previous[name]])),
        desired,
      );
      return removed
        ? `AWS doesn't document how to remove ${removed}. Set it to the value that you want instead of removing it${removed.endsWith("ExcludedTimeRanges") ? ", such as []" : ""}.`
        : undefined;
    },

    deriveParams: ({ config }) => {
      if (
        isSet(config, "SingleMetricAnomalyDetector") ===
        isSet(config, "MetricMathAnomalyDetector")
      ) {
        throw new Error(
          "A CloudWatchAnomalyDetector needs either SingleMetricAnomalyDetector or MetricMathAnomalyDetector.",
        );
      }
      return {};
    },
  });

export type CloudWatchAnomalyDetectorInstance = InstanceType<
  typeof CloudWatchAnomalyDetector
>;

type Subject = Pick<
  CloudWatchAnomalyDetectorCreateParams,
  "SingleMetricAnomalyDetector" | "MetricMathAnomalyDetector"
>;
type Settings = CloudWatchAnomalyDetectorUpdateParams;
type LiveDetector = NonNullable<
  DescribeAnomalyDetectorsOutput["AnomalyDetectors"]
>[number];

const putRequest = (
  subject: Subject,
  { Configuration, MetricCharacteristics }: Settings,
): PutAnomalyDetectorInput => ({
  SingleMetricAnomalyDetector: subject.SingleMetricAnomalyDetector,
  MetricMathAnomalyDetector: subject.MetricMathAnomalyDetector,
  Configuration: Configuration && {
    ...Configuration,
    ExcludedTimeRanges: Configuration.ExcludedTimeRanges?.map((range) => ({
      StartTime: new Date(range.StartTime),
      EndTime: new Date(range.EndTime),
    })),
  },
  MetricCharacteristics,
});

const timeOf = (date: Date) =>
  new Date(date).toISOString().replace(/\.\d+Z$/, "Z");

/** Returns the live settings in the form of config. */
function settingsOf(live: LiveDetector): Settings {
  const { Configuration, MetricCharacteristics } = live;
  return {
    Configuration: Configuration && {
      ...Configuration,
      ExcludedTimeRanges: Configuration.ExcludedTimeRanges?.map((range) => ({
        StartTime: timeOf(range.StartTime),
        EndTime: timeOf(range.EndTime),
      })),
    },
    MetricCharacteristics,
  };
}

async function readDetector(id: string): Promise<LiveDetector> {
  const live = await findDetector(
    { AnomalyDetectorIds: [id] },
    (entry) => entry.AnomalyDetectorId === id,
  );
  if (!live) {
    throw new ResourceNotFoundError("CloudWatchAnomalyDetector was not found");
  }
  return live;
}

/** Goes through the pages of detectors of both types. */
async function findDetector(
  filter: DescribeAnomalyDetectorsInput,
  matches: (entry: LiveDetector) => boolean,
): Promise<LiveDetector | undefined> {
  const cloudWatch = cloudWatchClient();
  let NextToken: string | undefined;
  try {
    do {
      const page = await cloudWatch.describeAnomalyDetectors({
        // Without this, CloudWatch might list only detectors of one metric.
        AnomalyDetectorTypes: ["SINGLE_METRIC", "METRIC_MATH"],
        ...filter,
        NextToken,
      });
      const found = page.AnomalyDetectors?.find(matches);
      if (found) return found;
      NextToken = page.NextToken || undefined;
    } while (NextToken);
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/** Returns the ID of a detector that a create with the params could change. */
async function findSameSubject(params: Subject): Promise<string | undefined> {
  const single = params.SingleMetricAnomalyDetector;
  const live = await findDetector(
    single
      ? { Namespace: single.Namespace, MetricName: single.MetricName }
      : {},
    (entry) => {
      const metric: unknown =
        entry.SingleMetricAnomalyDetector ??
        (entry.MetricName ? entry : undefined);
      return single
        ? isPlainObject(metric) &&
            mayBeSame(withDimensions(single), withDimensions(metric))
        : entry.MetricMathAnomalyDetector !== undefined &&
            mayBeSame(
              queriesOf(params.MetricMathAnomalyDetector),
              queriesOf(entry.MetricMathAnomalyDetector),
            );
    },
  );
  return live?.AnomalyDetectorId;
}

// A metric without dimensions isn't the same as one with them.
const withDimensions = <T extends object>(metric: T) => ({
  ...metric,
  Dimensions: (metric as { Dimensions?: unknown }).Dimensions ?? [],
});

const queriesOf = (
  detector: PutAnomalyDetectorInput["MetricMathAnomalyDetector"],
) =>
  (detector?.MetricDataQueries ?? []).map(({ Label: _, ...query }) => ({
    ...query,
    MetricStat: query.MetricStat && {
      ...query.MetricStat,
      Metric: withDimensions(query.MetricStat.Metric),
    },
  }));

/**
 * Whether two values could be the same for CloudWatch. It isn't documented
 * which defaults it fills in, so a member that only one of them has doesn't
 * make a difference. Lists are compared in any order.
 */
function mayBeSame(wanted: unknown, live: unknown): boolean {
  if (wanted == null || live == null) return true;
  if (Array.isArray(wanted) && Array.isArray(live)) {
    return (
      wanted.length === live.length &&
      wanted.every((entry) => live.some((other) => mayBeSame(entry, other)))
    );
  }
  if (isPlainObject(wanted) && isPlainObject(live)) {
    return Object.entries(wanted).every(([name, value]) =>
      mayBeSame(value, live[name]),
    );
  }
  return wanted === live;
}
