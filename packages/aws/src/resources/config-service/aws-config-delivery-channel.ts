// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  type ResourceOperationContext,
} from "@notation/resource";
import type { DescribeDeliveryChannelsOutput } from "@notation/blueprints-aws-config-service";
import { awsConfigClient } from "src/resources/config-service/client";
import { change, orMissing, removedParam } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings } from "src/resources/utils/settings";
import { keepContext, waiting } from "src/resources/utils/wait";
import { keptSetting, readOnly, takeoverRefusal } from "./shared";

const values = (
  await optionalPackage(
    "config-service",
    () => import("@notation/blueprints-aws-config-service/delivery-channel"),
  )
).values;

const NAME = "AWSConfigDeliveryChannel";

const snapshotValue = v.strictObject({
  /** How often AWS Config delivers a snapshot. */
  deliveryFrequency: v.picklist(
    values["configSnapshotDeliveryProperties.deliveryFrequency"],
  ),
});

export type AWSConfigDeliveryChannelKey = {
  DeliveryChannelName: string;
};

export type AWSConfigDeliveryChannelUpdateParams = {
  S3BucketName: string;
  S3KeyPrefix?: string;
  S3KmsKeyArn?: string;
  SnsTopicARN?: string;
  ConfigSnapshotDeliveryProperties?: v.InferOutput<typeof snapshotValue>;
  Recording?: boolean;
};

export type AWSConfigDeliveryChannelCreateParams = AWSConfigDeliveryChannelKey &
  AWSConfigDeliveryChannelUpdateParams & {
    ConfigurationRecorderName: string;
  };

export type AWSConfigDeliveryChannelReadResult = {};

export type AWSConfigDeliveryChannelSchema = {
  Key: AWSConfigDeliveryChannelKey;
  CreateParams: AWSConfigDeliveryChannelCreateParams;
  UpdateParams: AWSConfigDeliveryChannelUpdateParams;
  ReadResult: AWSConfigDeliveryChannelReadResult;
};

const awsConfigDeliveryChannel = resource<AWSConfigDeliveryChannelSchema>({
  type: "aws/config-service/AWSConfigDeliveryChannel",
  provider: "@notation/aws/resources/config-service",
  deletes: "recording of configuration changes from now on",
  requireCreateResult: true,
  untested: true,
});

const awsConfigDeliveryChannelItems = {
  /**
   * The name of the delivery channel.
   *
   * Constraint: 1 to 256 characters
   */
  DeliveryChannelName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
  },
  /** The name of the recorder, which has to exist before the channel. Deploy starts and stops it. */
  ConfigurationRecorderName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
  },
  /** The bucket that gets the history and the snapshots. AWS Config needs permission to write to it. */
  S3BucketName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** The start of the key of each file. */
  S3KeyPrefix: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /** The ARN of the KMS key that encrypts the files. */
  S3KmsKeyArn: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /** The ARN of the SNS topic that hears of each change. */
  SnsTopicARN: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /** The snapshots of all resources. */
  ConfigSnapshotDeliveryProperties: {
    propertyType: "param",
    presence: "optional",
    value: snapshotValue,
  },
  /**
   * Whether the recorder records. AWS Config can't start it before a channel exists, so this belongs to the channel.
   *
   * Default: `true`.
   */
  Recording: {
    propertyType: "param",
    presence: "optional",
    default: true,
    value: v.boolean(),
  },
} as const;

/** The settings that an update can't remove, as far as AWS documents it. */
const KEPT = [
  "S3KeyPrefix",
  "S3KmsKeyArn",
  "SnsTopicARN",
  "ConfigSnapshotDeliveryProperties",
] as const;

type Params = AWSConfigDeliveryChannelUpdateParams;
type Settings = Omit<Params, "Recording">;
type Channel = NonNullable<
  DescribeDeliveryChannelsOutput["DeliveryChannels"]
>[number];
type Context = ResourceOperationContext | undefined;

/**
 * Untested. Replacement is disabled. Delivers what AWS Config records to an S3
 * bucket, and starts the recorder. Destroy stops the recorder first. Deploy
 * reads the channel before it creates it, and refuses one that exists. If
 * someone else creates it between the read and the create, deploy overwrites it.
 *
 * Follows the blueprint `aws/config-service/delivery-channel` at version 1.0.0.
 */
export const AWSConfigDeliveryChannel = awsConfigDeliveryChannel
  .defineSchema(awsConfigDeliveryChannelItems)
  .defineOperations({
    create: async (params, context) => {
      const name = params.DeliveryChannelName;
      if (!createdKey(context)) {
        if (await orMissing(readChannel(name))) {
          throw takeoverRefusal(NAME, name);
        }
        try {
          await putChannel(name, params);
        } catch (error) {
          throw mapToStandardCreateError(error);
        }
      }
      if (params.Recording ?? true) {
        await finishCreate(NAME, name, context, (current) =>
          setRecording(params.ConfigurationRecorderName, true, current),
        );
      }
    },

    read: async (key, _context, params) => {
      checkCreated(NAME, key.DeliveryChannelName);
      const live = liveSettings(await readChannel(key.DeliveryChannelName));
      const recorder = params?.ConfigurationRecorderName;
      return {
        ...key,
        S3BucketName: live.S3BucketName,
        ...observedSettings<Settings>(KEPT, live, params),
        ...(recorder && { Recording: (await isRecording(recorder)) ?? false }),
      };
    },

    update: async (key, patch, params, state, context) =>
      keepContext(context, async () => {
        const name = key.DeliveryChannelName;
        const settings = Object.keys(patch).some((p) => p !== "Recording");
        if (settings && !context?.updated) {
          const removed = KEPT.find(
            (param) => param in patch && params[param] === undefined,
          );
          if (removed)
            throw new Error(keptSetting("delivery channel", removed));
          // AWS doesn't say what an update does to a setting that it leaves out.
          const live = liveSettings(await readChannel(name));
          const sent: Settings = { ...live };
          for (const param of ["S3BucketName", ...KEPT] as const) {
            Object.assign(sent, { [param]: params[param] ?? live[param] });
          }
          await change(() => putChannel(name, sent));
        }
        if ("Recording" in patch) {
          await setRecording(
            state.ConfigurationRecorderName,
            params.Recording ?? true,
            { ...context, updated: true },
          );
        }
      }),

    // AWS Config refuses to delete the channel while the recorder runs.
    delete: async (key, state, context) =>
      keepContext(context, async () => {
        const name = key.DeliveryChannelName;
        if (!(await orMissing(readChannel(name)))) return;
        const recorder = state?.ConfigurationRecorderName;
        if (recorder && (await isRecording(recorder))) {
          await setRecording(recorder, false, context);
        }
        await deleteChannel(name);
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this ${NAME} would leave a gap in the record of changes.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const removed = removedParam(previous, desired, KEPT);
      return removed && keptSetting("delivery channel", removed);
    },
  });

export type AWSConfigDeliveryChannelInstance = InstanceType<
  typeof AWSConfigDeliveryChannel
>;

const putChannel = (name: string, settings: Settings) =>
  awsConfigClient().putDeliveryChannel({
    DeliveryChannel: {
      name,
      s3BucketName: settings.S3BucketName,
      s3KeyPrefix: settings.S3KeyPrefix,
      s3KmsKeyArn: settings.S3KmsKeyArn,
      snsTopicARN: settings.SnsTopicARN,
      configSnapshotDeliveryProperties:
        settings.ConfigSnapshotDeliveryProperties,
    },
  });

const liveSettings = (live: Channel): Settings => ({
  S3BucketName: live.s3BucketName!,
  S3KeyPrefix: live.s3KeyPrefix,
  S3KmsKeyArn: live.s3KmsKeyArn,
  SnsTopicARN: live.snsTopicARN,
  ConfigSnapshotDeliveryProperties:
    live.configSnapshotDeliveryProperties as Settings["ConfigSnapshotDeliveryProperties"],
});

const readChannel = (name: string): Promise<Channel> =>
  readOnly(NAME, async () => {
    const output = await awsConfigClient().describeDeliveryChannels({
      DeliveryChannelNames: [name],
    });
    return output.DeliveryChannels;
  });

/** Whether the recorder records. Returns undefined if it doesn't exist. */
async function isRecording(name: string): Promise<boolean | undefined> {
  const status = await orMissing(
    readOnly("recorder", async () => {
      const output =
        await awsConfigClient().describeConfigurationRecorderStatus({
          ConfigurationRecorderNames: [name],
        });
      return output.ConfigurationRecordersStatus;
    }),
  );
  return status && status.recording === true;
}

/** Starts or stops the recorder once, then waits until it has an effect. */
async function setRecording(
  ConfigurationRecorderName: string,
  wanted: boolean,
  context: Context,
): Promise<void> {
  if ((await isRecording(ConfigurationRecorderName)) === wanted) return;
  const client = awsConfigClient();
  if (!context?.sent) {
    await change(() =>
      wanted
        ? client.startConfigurationRecorder({ ConfigurationRecorderName })
        : client.stopConfigurationRecorder({ ConfigurationRecorderName }),
    );
  }
  throw waiting(
    `AWS Config to ${wanted ? "start" : "stop"} the recorder ${ConfigurationRecorderName}`,
    context,
    { sent: true },
  );
}

async function deleteChannel(DeliveryChannelName: string): Promise<void> {
  const client = awsConfigClient();
  try {
    await client.deleteDeliveryChannel({ DeliveryChannelName });
  } catch (error) {
    const known = matchError(error, client.deleteDeliveryChannel);
    if (known?.kind === "not found") return;
    if (known?.kind !== "refused") throw mapToStandardError(error, { known });
    throw new ResourceDeletionRefusedError(
      `AWS Config refused to delete the delivery channel ${DeliveryChannelName}: ${(error as Error).message} Stop the recorder that uses it, then try again.`,
      { cause: error },
    );
  }
}
