// Checking level: untested
import * as v from "valibot";
import { isUnknownAfterApply, resource } from "@notation/resource";
import type { DescribeConfigurationRecordersOutput } from "@notation/blueprints-aws-config-service";
import { awsConfigClient } from "src/resources/config-service/client";
import {
  change,
  orMissing,
  remove,
  removedParam,
} from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import {
  keptSetting,
  readOnly,
  readTags,
  setTags,
  takeoverRefusal,
} from "./shared";

const values = (
  await optionalPackage(
    "config-service",
    () =>
      import("@notation/blueprints-aws-config-service/configuration-recorder"),
  )
).values;

const NAME = "AWSConfigConfigurationRecorder";

const recordingGroupValue = v.strictObject({
  /** Whether to record all types, except for IAM users, groups, roles and policies. */
  allSupported: v.optional(v.boolean()),
  /** Whether `allSupported` includes those IAM types. */
  includeGlobalResourceTypes: v.optional(v.boolean()),
  /** The only types to record. */
  resourceTypes: v.optional(
    v.array(v.picklist(values["recordingGroup.resourceTypes"])),
  ),
  /** The types not to record. */
  exclusionByResourceTypes: v.optional(
    v.strictObject({
      resourceTypes: v.array(
        v.picklist(
          values["recordingGroup.exclusionByResourceTypes.resourceTypes"],
        ),
      ),
    }),
  ),
  /** Which of the settings above counts. */
  recordingStrategy: v.optional(
    v.strictObject({
      useOnly: v.picklist(values["recordingGroup.recordingStrategy.useOnly"]),
    }),
  ),
});

const recordingModeValue = v.strictObject({
  /** `CONTINUOUS` records each change, and `DAILY` the last state of a day. */
  recordingFrequency: v.picklist(values["recordingMode.recordingFrequency"]),
  /**
   * The types with another frequency.
   *
   * Constraint: 0 to 1 entries
   */
  recordingModeOverrides: v.optional(
    v.pipe(
      v.array(
        v.strictObject({
          description: v.optional(v.string()),
          resourceTypes: v.array(
            v.picklist(
              values["recordingMode.recordingModeOverrides[].resourceTypes"],
            ),
          ),
          recordingFrequency: v.picklist(
            values["recordingMode.recordingModeOverrides[].recordingFrequency"],
          ),
        }),
      ),
      v.maxLength(1),
    ),
  ),
});

export type AWSConfigConfigurationRecorderKey = {
  ConfigurationRecorderName: string;
};

export type AWSConfigConfigurationRecorderUpdateParams = {
  RoleARN: string;
  RecordingGroup?: v.InferOutput<typeof recordingGroupValue>;
  RecordingMode?: v.InferOutput<typeof recordingModeValue>;
  Tags?: Tags;
};

export type AWSConfigConfigurationRecorderCreateParams =
  AWSConfigConfigurationRecorderKey &
    AWSConfigConfigurationRecorderUpdateParams;

export type AWSConfigConfigurationRecorderReadResult = {
  Arn?: string;
};

export type AWSConfigConfigurationRecorderSchema = {
  Key: AWSConfigConfigurationRecorderKey;
  CreateParams: AWSConfigConfigurationRecorderCreateParams;
  UpdateParams: AWSConfigConfigurationRecorderUpdateParams;
  ReadResult: AWSConfigConfigurationRecorderReadResult;
};

const awsConfigConfigurationRecorder =
  resource<AWSConfigConfigurationRecorderSchema>({
    type: "aws/config-service/AWSConfigConfigurationRecorder",
    provider: "@notation/aws/resources/config-service",
    deletes: "recording of configuration changes from now on",
    requireCreateResult: true,
    untested: true,
  });

const awsConfigConfigurationRecorderItems = {
  /**
   * The name of the recorder.
   *
   * Constraint: 1 to 256 characters
   */
  ConfigurationRecorderName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
  },
  /** The ARN of the role with which AWS Config reads your resources. */
  RoleARN: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** What to record. Without it, AWS Config records all types except for the IAM ones. */
  RecordingGroup: {
    propertyType: "param",
    presence: "optional",
    value: recordingGroupValue,
  },
  /** How often to record. */
  RecordingMode: {
    propertyType: "param",
    presence: "optional",
    value: recordingModeValue,
  },
  /**
   * The tags of the recorder.
   *
   * Constraint: 0 to 50 entries
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** The ARN of the recorder. */
  Arn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

/** The settings that an update can't remove, as far as AWS documents it. */
const KEPT = ["RecordingGroup", "RecordingMode"] as const;

type Params = AWSConfigConfigurationRecorderUpdateParams;
type Recorder = NonNullable<
  DescribeConfigurationRecordersOutput["ConfigurationRecorders"]
>[number];

/**
 * Untested. Replacement is disabled. Says what AWS Config records in a region.
 * It records nothing until `AWSConfigDeliveryChannel` starts it. Deploy reads
 * the recorder before it creates it, and refuses one that exists. If someone
 * else creates it between the read and the create, deploy overwrites it.
 *
 * Follows the blueprint `aws/config-service/configuration-recorder` at version 1.0.0.
 */
export const AWSConfigConfigurationRecorder = awsConfigConfigurationRecorder
  .defineSchema(awsConfigConfigurationRecorderItems)
  .defineOperations({
    create: async (params) => {
      const name = params.ConfigurationRecorderName;
      if (await orMissing(readRecorder(name))) {
        throw takeoverRefusal(NAME, name);
      }
      try {
        await awsConfigClient().putConfigurationRecorder({
          ConfigurationRecorder: recorderRequest(name, params),
          Tags: tagList(params.Tags, "Key", "Value"),
        });
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    read: async (key, _context, params) => {
      const live = await readRecorder(key.ConfigurationRecorderName);
      return {
        ...key,
        RoleARN: live.roleARN!,
        ...observedSettings<Params>(KEPT, liveSettings(live), params),
        Tags: await readTags(NAME, live.arn),
        Arn: live.arn,
      };
    },

    update: async ({ ConfigurationRecorderName: name }, patch, params) => {
      const live = await readRecorder(name);
      if (Object.keys(patch).some((param) => param !== "Tags")) {
        const removed = KEPT.find(
          (param) => param in patch && params[param] === undefined,
        );
        if (removed) throw new Error(keptSetting("recorder", removed));
        // AWS doesn't say what an update does to a setting that it leaves out.
        const settings = liveSettings(live);
        await change(() =>
          awsConfigClient().putConfigurationRecorder({
            ConfigurationRecorder: recorderRequest(name, {
              RoleARN: params.RoleARN,
              RecordingGroup: params.RecordingGroup ?? settings.RecordingGroup,
              RecordingMode: params.RecordingMode
                ? { recordingModeOverrides: [], ...params.RecordingMode }
                : settings.RecordingMode,
            }),
          }),
        );
      }
      if ("Tags" in patch) await setTags(NAME, live.arn, params.Tags ?? {});
    },

    delete: ({ ConfigurationRecorderName }) =>
      remove(() =>
        awsConfigClient().deleteConfigurationRecorder({
          ConfigurationRecorderName,
        }),
      ),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this ${NAME} would leave a gap in the record of changes.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const removed = removedParam(previous, desired, KEPT);
      return removed && keptSetting("recorder", removed);
    },
  });

export type AWSConfigConfigurationRecorderInstance = InstanceType<
  typeof AWSConfigConfigurationRecorder
>;

const recorderRequest = (name: string, params: Params) => ({
  name,
  roleARN: params.RoleARN,
  recordingGroup: params.RecordingGroup,
  recordingMode: params.RecordingMode,
});

const liveSettings = (live: Recorder): Params => ({
  RoleARN: live.roleARN!,
  RecordingGroup: live.recordingGroup as Params["RecordingGroup"],
  RecordingMode: live.recordingMode as Params["RecordingMode"],
});

const readRecorder = (name: string): Promise<Recorder> =>
  readOnly(NAME, async () => {
    const output = await awsConfigClient().describeConfigurationRecorders({
      ConfigurationRecorderNames: [name],
    });
    return output.ConfigurationRecorders;
  });
