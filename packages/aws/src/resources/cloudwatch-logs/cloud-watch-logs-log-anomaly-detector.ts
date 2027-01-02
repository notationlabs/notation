// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  GetLogAnomalyDetectorOutput,
  ListLogAnomalyDetectorsOutput,
} from "@notation/blueprints-aws-cloudwatch-logs";
import { values } from "@notation/blueprints-aws-cloudwatch-logs/log-anomaly-detector";
import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import { keepContext, waiting } from "src/resources/utils/wait";

export type CloudWatchLogsLogAnomalyDetectorKey = {
  AnomalyDetectorArn: string;
};

export type CloudWatchLogsLogAnomalyDetectorUpdateParams = {
  EvaluationFrequency?: (typeof values.evaluationFrequency)[number];
  FilterPattern?: string;
  AnomalyVisibilityTime?: number;
  Enabled?: boolean;
};

export type CloudWatchLogsLogAnomalyDetectorCreateParams =
  CloudWatchLogsLogAnomalyDetectorUpdateParams & {
    LogGroupArnList: string[];
    DetectorName: string;
    KmsKeyId?: string;
  };

export type CloudWatchLogsLogAnomalyDetectorSchema = {
  Key: CloudWatchLogsLogAnomalyDetectorKey;
  CreateParams: CloudWatchLogsLogAnomalyDetectorCreateParams;
  UpdateParams: CloudWatchLogsLogAnomalyDetectorUpdateParams;
  ReadResult: {};
};

const cloudWatchLogsLogAnomalyDetector =
  resource<CloudWatchLogsLogAnomalyDetectorSchema>({
    type: "aws/cloudwatch-logs/CloudWatchLogsLogAnomalyDetector",
    provider: "@notation/aws/resources",
    deletes: "trained model and anomalies",
    untested: true,
    // The blueprint doesn't say how soon a read finds a new detector.
    readLagsCreate: true,
  });

const cloudWatchLogsLogAnomalyDetectorSchema =
  cloudWatchLogsLogAnomalyDetector.defineSchema({
    AnomalyDetectorArn: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /** The ARN of the log group to watch. A detector watches only one. */
    LogGroupArnList: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(
        v.array(
          v.pipe(
            v.string(),
            v.maxLength(2_048),
            v.regex(
              /^arn:[^:]+:logs:[^:]+:\d{12}:log-group:[\w#+=/,.@-]+$/,
              "Expected the ARN of a log group without :* at its end",
            ),
          ),
        ),
        v.length(1),
      ),
    },
    /** Deploy refuses a name that a detector of the log group has. */
    DetectorName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /** How often the detector looks for anomalies. */
    EvaluationFrequency: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(values.evaluationFrequency),
    },
    /** Limits the detector to the events that match. */
    FilterPattern: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.string(), v.maxLength(1_024)),
    },
    /** The ARN of the KMS key that encrypts the detector and its findings. */
    KmsKeyId: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.pipe(
        v.string(),
        v.maxLength(256),
        v.regex(
          /^arn:aws[a-z-]*:kms:[-a-z0-9]*:[0-9]*:key\/[-a-z0-9]+$/,
          "Expected the ARN of a KMS key",
        ),
      ),
    },
    /** How many days an anomaly stays visible, from 7 to 90. */
    AnomalyVisibilityTime: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.number(), v.integer(), v.minValue(7), v.maxValue(90)),
    },
    /** `false` pauses the detector. A new detector can't start paused. */
    Enabled: {
      propertyType: "param",
      presence: "optional",
      value: v.boolean(),
      default: true,
    },
  } as const);

const SETTINGS = [
  "EvaluationFrequency",
  "FilterPattern",
  "AnomalyVisibilityTime",
] as const;

/**
 * Untested. Replacement is disabled. Learns the patterns in the events of a log
 * group, and reports what differs from them. Deploy doesn't wait for the
 * training to end. Create fails when the log group has a detector with the
 * name, and deploy doesn't take it over. Tags aren't managed.
 *
 * Follows the blueprint `aws/cloudwatch-logs/log-anomaly-detector` at version
 * 1.0.0.
 */
export const CloudWatchLogsLogAnomalyDetector =
  cloudWatchLogsLogAnomalyDetectorSchema.defineOperations({
    create: async (params) => {
      const name = params.DetectorName;
      if (params.Enabled === false) {
        throw new Error(
          `CloudWatch Logs starts each new anomaly detector. Deploy ${name} without Enabled first, then set Enabled to false.`,
        );
      }
      const existing = await listDetectors(params.LogGroupArnList[0]);
      if (existing.some((entry) => entry.detectorName === name)) {
        throw new Error(takenMessage(name));
      }
      const logs = cloudWatchLogsClient();
      let arn: string | undefined;
      try {
        ({ anomalyDetectorArn: arn } = await logs.createLogAnomalyDetector({
          logGroupArnList: params.LogGroupArnList,
          detectorName: name,
          evaluationFrequency: params.EvaluationFrequency,
          filterPattern: params.FilterPattern,
          kmsKeyId: params.KmsKeyId,
          anomalyVisibilityTime: params.AnomalyVisibilityTime,
        }));
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
      if (!arn) {
        throw new Error(
          `CloudWatch Logs returned no ARN for the anomaly detector ${name}. Check the detectors of the log group before you deploy again.`,
        );
      }
      // The blueprint doesn't say what a create does for a log group that has a
      // detector, so check that this one is new.
      if (existing.some((entry) => entry.anomalyDetectorArn === arn)) {
        throw new Error(
          `CloudWatch Logs returned the anomaly detector ${arn}, which the log group already had, and made no new one. Delete that detector first if you don't need it.`,
        );
      }
      return { AnomalyDetectorArn: arn };
    },

    // The params that can't change are left out.
    read: async ({ AnomalyDetectorArn }, _context, params) => {
      const live = await readDetector(AnomalyDetectorArn);
      if (live.anomalyDetectorStatus === "FAILED") {
        throw new Error(
          `CloudWatch Logs reports that the anomaly detector ${AnomalyDetectorArn} failed. Check the log group and the KMS key, destroy the detector and deploy again.`,
        );
      }
      return {
        AnomalyDetectorArn,
        ...observedSettings(SETTINGS, settingsOf(live), params),
        Enabled: isEnabled(live),
      };
    },

    // Each update has to say whether the detector is enabled. It isn't
    // documented what happens to a setting that the request leaves out, so this
    // also sends what someone else has set.
    update: async ({ AnomalyDetectorArn }, patch, params, _state, context) =>
      keepContext(context, async () => {
        const enabled = params.Enabled ?? true;
        const live = await readDetector(AnomalyDetectorArn);
        if (!context?.sent) {
          const settings = settingsToSend(
            SETTINGS,
            settingsOf(live),
            patch,
            params,
          );
          const logs = cloudWatchLogsClient();
          try {
            await logs.updateLogAnomalyDetector({
              anomalyDetectorArn: AnomalyDetectorArn,
              evaluationFrequency: settings.EvaluationFrequency,
              filterPattern: settings.FilterPattern,
              anomalyVisibilityTime: settings.AnomalyVisibilityTime,
              enabled,
            });
          } catch (error) {
            throw mapToStandardError(error, {
              known: matchError(error, logs.updateLogAnomalyDetector),
            });
          }
        }
        if (isEnabled(live) === enabled) return;
        throw waiting(
          `CloudWatch Logs to ${enabled ? "start" : "pause"} the anomaly detector ${AnomalyDetectorArn}`,
          context,
          { sent: true },
        );
      }),

    delete: async ({ AnomalyDetectorArn }) => {
      const logs = cloudWatchLogsClient();
      try {
        await logs.deleteLogAnomalyDetector({
          anomalyDetectorArn: AnomalyDetectorArn,
        });
      } catch (error) {
        const known = matchError(error, logs.deleteLogAnomalyDetector);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace || !desired) return undefined;
      const removed = SETTINGS.find(
        (name) => previous[name] !== undefined && desired[name] === undefined,
      );
      return removed
        ? `AWS doesn't document how to remove ${removed}. Set it to the value that you want instead of removing it.`
        : undefined;
    },
  });

export type CloudWatchLogsLogAnomalyDetectorInstance = InstanceType<
  typeof CloudWatchLogsLogAnomalyDetector
>;

type Listed = NonNullable<
  ListLogAnomalyDetectorsOutput["anomalyDetectors"]
>[number];

const takenMessage = (name: string) =>
  `The log group already has an anomaly detector named ${name}, and Notation can't confirm that this deployment created it. Choose another name. If an earlier deploy was interrupted and made this detector, delete it and deploy again.`;

const isEnabled = (live: GetLogAnomalyDetectorOutput) =>
  live.anomalyDetectorStatus !== "PAUSED";

const settingsOf = (
  live: GetLogAnomalyDetectorOutput,
): CloudWatchLogsLogAnomalyDetectorUpdateParams => ({
  EvaluationFrequency: live.evaluationFrequency,
  FilterPattern: live.filterPattern,
  AnomalyVisibilityTime: live.anomalyVisibilityTime,
});

async function readDetector(
  anomalyDetectorArn: string,
): Promise<GetLogAnomalyDetectorOutput> {
  const logs = cloudWatchLogsClient();
  let live: GetLogAnomalyDetectorOutput | undefined;
  try {
    live = await logs.getLogAnomalyDetector({ anomalyDetectorArn });
  } catch (error) {
    const known = matchError(error, logs.getLogAnomalyDetector);
    if (known?.kind !== "not found") {
      throw mapToStandardError(error, { known });
    }
  }
  if (!live || live.anomalyDetectorStatus === "DELETED") {
    throw new ResourceNotFoundError(
      "CloudWatchLogsLogAnomalyDetector was not found",
    );
  }
  return live;
}

async function listDetectors(filterLogGroupArn: string): Promise<Listed[]> {
  const logs = cloudWatchLogsClient();
  const detectors: Listed[] = [];
  let nextToken: string | undefined;
  try {
    do {
      const page = await logs.listLogAnomalyDetectors({
        filterLogGroupArn,
        nextToken,
      });
      detectors.push(...(page.anomalyDetectors ?? []));
      nextToken = page.nextToken || undefined;
    } while (nextToken);
  } catch (error) {
    throw mapToStandardError(error);
  }
  return detectors;
}
