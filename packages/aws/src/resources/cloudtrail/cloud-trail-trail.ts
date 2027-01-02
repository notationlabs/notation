// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import type {
  CreateTrailInput,
  GetTrailOutput,
  UpdateTrailInput,
} from "@notation/blueprints-aws-cloudtrail";
import { cloudTrailClient } from "src/resources/cloudtrail/client";
import { removedParam } from "src/resources/utils/calls";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { optionalPackage } from "src/resources/utils/optional-package";
import { inConfigForm } from "src/resources/utils/same-form";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import {
  advancedEventSelectorsValue,
  change,
  create,
  kmsKeyArnValue,
  readOrMissing,
  readTags,
  remove,
  setTags,
} from "./shared";

const values = (
  await optionalPackage(
    "cloudtrail",
    () => import("@notation/blueprints-aws-cloudtrail/trail"),
  )
).values;

const NAME = "CloudTrailTrail";

const eventSelectorsValue = v.pipe(
  v.array(
    v.strictObject({
      /** Whether to record events that read, that write, or both. */
      ReadWriteType: v.picklist(values["EventSelectors[].ReadWriteType"]),
      /** Whether to record management events, such as the creation of a role. */
      IncludeManagementEvents: v.boolean(),
      /** The S3 objects, Lambda functions and DynamoDB tables whose data events to record. */
      DataResources: v.optional(
        v.array(
          v.strictObject({
            /** Such as `AWS::S3::Object`. */
            Type: v.string(),
            /** The ARNs, or the starts of ARNs. */
            Values: v.optional(v.array(v.string())),
          }),
        ),
      ),
      /** The services whose management events to leave out, such as `kms.amazonaws.com`. */
      ExcludeManagementEventSources: v.optional(v.array(v.string())),
    }),
  ),
  v.minLength(1),
  v.maxLength(5),
);

type EventSelectors = v.InferOutput<typeof eventSelectorsValue>;
type AdvancedEventSelectors = v.InferOutput<typeof advancedEventSelectorsValue>;

export type CloudTrailTrailKey = {
  TrailARN: string;
};

export type CloudTrailTrailUpdateParams = {
  S3BucketName: string;
  S3KeyPrefix?: string;
  SnsTopicName?: string;
  IncludeGlobalServiceEvents?: boolean;
  IsMultiRegionTrail?: boolean;
  LogFileValidationEnabled?: boolean;
  CloudWatchLogsLogGroupArn?: string;
  CloudWatchLogsRoleArn?: string;
  KmsKeyId?: string;
  IsOrganizationTrail?: boolean;
  RecursiveLogging?: boolean;
  EventSelectors?: EventSelectors;
  AdvancedEventSelectors?: AdvancedEventSelectors;
  IsLogging?: boolean;
  TagsList?: Tags;
};

export type CloudTrailTrailCreateParams = CloudTrailTrailUpdateParams & {
  Name: string;
};

export type CloudTrailTrailReadResult = {
  SnsTopicARN?: string;
};

export type CloudTrailTrailSchema = {
  Key: CloudTrailTrailKey;
  CreateParams: CloudTrailTrailCreateParams;
  UpdateParams: CloudTrailTrailUpdateParams;
  ReadResult: CloudTrailTrailReadResult;
};

const cloudTrailTrail = resource<CloudTrailTrailSchema>({
  type: "aws/cloudtrail/CloudTrailTrail",
  provider: "@notation/aws/resources/cloudtrail",
  deletes: "recording of events from now on",
  untested: true,
});

const cloudTrailTrailItems = {
  /** The ARN of the trail. */
  TrailARN: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The name of the trail.
   *
   * Constraint: 3 to 128 ASCII letters, digits, periods, underscores or hyphens. Start and end with a letter or digit. Adjacent punctuation and IP-address format are invalid.
   */
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.minLength(3),
      v.maxLength(128),
      v.regex(
        /^[a-zA-Z0-9]+([._-][a-zA-Z0-9]+)*$/,
        "Expected letters and digits with single periods, underscores or hyphens between them",
      ),
    ),
  },
  /** The bucket that gets the log files. Its policy must let CloudTrail write to it. */
  S3BucketName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** The start of the key of each log file. */
  S3KeyPrefix: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /** The name or the ARN of the SNS topic that hears of each log file. */
  SnsTopicName: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /** Whether to record events of global services, such as IAM. */
  IncludeGlobalServiceEvents: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Whether to record events of all regions. AWS records only those of the current region unless you set it. */
  IsMultiRegionTrail: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Whether CloudTrail also delivers digest files, which show if someone changed a log file. AWS leaves it off unless you set it. */
  LogFileValidationEnabled: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The CloudWatch Logs group that also gets the events. Needs `CloudWatchLogsRoleArn`. */
  CloudWatchLogsLogGroupArn: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /** The role with which CloudTrail writes to the group. */
  CloudWatchLogsRoleArn: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /** The ARN of the KMS key that encrypts the log files. */
  KmsKeyId: {
    propertyType: "param",
    presence: "optional",
    value: kmsKeyArnValue,
  },
  /** Whether to record events of every account in the organization. Only its management account can set it. */
  IsOrganizationTrail: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Whether to record the events that the delivery of this trail's own log files causes. AWS records them unless you set it to `false`. */
  RecursiveLogging: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Which events to record. Without selectors, a new trail records all management events. */
  EventSelectors: {
    propertyType: "param",
    presence: "optional",
    value: eventSelectorsValue,
  },
  /** Which events to record, in place of `EventSelectors`. */
  AdvancedEventSelectors: {
    propertyType: "param",
    presence: "optional",
    value: advancedEventSelectorsValue,
  },
  /**
   * Whether the trail records events.
   *
   * Default: `true`.
   */
  IsLogging: {
    propertyType: "param",
    presence: "optional",
    default: true,
    value: v.boolean(),
  },
  /**
   * The tags of the trail.
   *
   * Constraint: keys 1 to 128 characters, values 1 to 256 characters
   *
   * Default: `{}`.
   */
  TagsList: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** The ARN of the topic in `SnsTopicName`. */
  SnsTopicARN: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

/** The settings that an update can't remove, as far as AWS documents it. */
const KEPT = [
  "S3KeyPrefix",
  "SnsTopicName",
  "IncludeGlobalServiceEvents",
  "IsMultiRegionTrail",
  "LogFileValidationEnabled",
  "IsOrganizationTrail",
  "RecursiveLogging",
] as const;

/** The settings that an update removes with an empty text. */
const CLEARABLE = [
  "CloudWatchLogsLogGroupArn",
  "CloudWatchLogsRoleArn",
  "KmsKeyId",
] as const;

const SETTINGS = ["S3BucketName", ...KEPT, ...CLEARABLE] as const;

type Params = CloudTrailTrailUpdateParams;
type Settings = Pick<Params, (typeof SETTINGS)[number]>;
type LiveTrail = NonNullable<GetTrailOutput["Trail"]>;
type Context = ResourceOperationContext | undefined;

/**
 * Untested. Replacement is disabled. Records the events of an AWS account in an
 * S3 bucket. Create starts the recording, and fails if a trail has the name.
 * Deploy starts it again if someone stopped it.
 *
 * Follows the blueprint `aws/cloudtrail/trail` at version 1.0.0.
 */
export const CloudTrailTrail = cloudTrailTrail
  .defineSchema(cloudTrailTrailItems)
  .defineOperations({
    create: async (params, context) => {
      checkSelectors(params);
      const TrailARN = createdKey(context) ?? (await createTrail(params));
      await finishCreate(NAME, TrailARN, context, async (current) => {
        if (!current.configured && selects(params)) {
          await putSelectors(TrailARN, params);
        }
        if (params.IsLogging ?? true) {
          await setLogging(TrailARN, true, current, { configured: true });
        }
      });
      return { TrailARN };
    },

    // Name can't change, so it is left out.
    read: async (key, _context, params) => {
      checkCreated(NAME, key.TrailARN);
      const trail = await readTrail(key.TrailARN);
      return {
        ...key,
        ...observedSettings<Settings>(
          SETTINGS,
          inFormOfConfig(liveSettings(trail), params),
          params,
        ),
        ...(params && selects(params)
          ? await observedSelectors(key.TrailARN, params)
          : {}),
        IsLogging: await isLogging(key.TrailARN),
        TagsList: await readTags(NAME, key.TrailARN),
        SnsTopicARN: trail.SnsTopicARN,
      };
    },

    update: async ({ TrailARN }, patch, params, _state, context) =>
      keepContext(context, async () => {
        if (!context?.configured) {
          const removed = removedSetting(
            Object.fromEntries(Object.keys(patch).map((name) => [name, true])),
            params,
          );
          if (removed) throw new Error(removed);
          checkSelectors(params);
          if (SETTINGS.some((name) => name in patch)) {
            const live = liveSettings(await readTrail(TrailARN));
            await change(() =>
              cloudTrailClient().updateTrail(
                updateRequest(TrailARN, patch, params, live),
              ),
            );
          }
          if ("EventSelectors" in patch || "AdvancedEventSelectors" in patch) {
            await putSelectors(TrailARN, params);
          }
          if ("TagsList" in patch) {
            await setTags(NAME, TrailARN, params.TagsList ?? {});
          }
        }
        if ("IsLogging" in patch) {
          await setLogging(TrailARN, params.IsLogging ?? true, context, {
            configured: true,
          });
        }
      }),

    delete: async ({ TrailARN }) => {
      await remove(() => cloudTrailClient().deleteTrail({ Name: TrailARN }));
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this ${NAME} would leave a gap in the record of events.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      return removedSetting(previous, desired);
    },
  });

export type CloudTrailTrailInstance = InstanceType<typeof CloudTrailTrail>;

const selects = (params: Partial<Params>) =>
  params.EventSelectors !== undefined ||
  params.AdvancedEventSelectors !== undefined;

function checkSelectors(params: Params): void {
  if (params.EventSelectors && params.AdvancedEventSelectors) {
    throw new Error(
      "A trail can't have both EventSelectors and AdvancedEventSelectors. Set one of them.",
    );
  }
}

/** Why deploy can't make a change that removes a setting from the config. */
function removedSetting(
  previous: { [name in keyof Params]?: unknown },
  desired: Params,
): string | undefined {
  const removed = removedParam(previous, desired, KEPT);
  if (removed) {
    return `AWS doesn't document how an update removes ${removed} from a trail. Set the value that you want instead.`;
  }
  const selected =
    previous.EventSelectors !== undefined ||
    previous.AdvancedEventSelectors !== undefined;
  return selected && !selects(desired)
    ? "CloudTrail keeps the event selectors of a trail. Set EventSelectors or AdvancedEventSelectors to the events that you want to record instead of removing them."
    : undefined;
}

const settingsRequest = (settings: Settings) => ({
  S3BucketName: settings.S3BucketName,
  S3KeyPrefix: settings.S3KeyPrefix,
  SnsTopicName: settings.SnsTopicName,
  IncludeGlobalServiceEvents: settings.IncludeGlobalServiceEvents,
  IsMultiRegionTrail: settings.IsMultiRegionTrail,
  EnableLogFileValidation: settings.LogFileValidationEnabled,
  CloudWatchLogsLogGroupArn: settings.CloudWatchLogsLogGroupArn,
  CloudWatchLogsRoleArn: settings.CloudWatchLogsRoleArn,
  KmsKeyId: settings.KmsKeyId,
  IsOrganizationTrail: settings.IsOrganizationTrail,
  RecursiveLogging: settings.RecursiveLogging,
});

async function createTrail(
  params: CloudTrailTrailCreateParams,
): Promise<string> {
  const request: CreateTrailInput = {
    Name: params.Name,
    ...settingsRequest(params),
    TagsList: tagList(params.TagsList, "Key", "Value"),
  };
  const output = await create("trail", params.Name, () =>
    cloudTrailClient().createTrail(request),
  );
  if (!output.TrailARN) {
    throw new Error(
      "CreateTrail returned no TrailARN. Check your account before you deploy again.",
    );
  }
  return output.TrailARN;
}

/**
 * AWS doesn't say what an update does to a setting that it leaves out. So the
 * update sends back the live value of each setting that the config doesn't set.
 */
function updateRequest(
  Name: string,
  patch: object,
  params: Params,
  live: Settings,
): UpdateTrailInput {
  const settings: Settings = { ...live };
  for (const name of SETTINGS) {
    const cleared = CLEARABLE.some((other) => other === name) && name in patch;
    const value = params[name] ?? (cleared ? "" : live[name]);
    Object.assign(settings, { [name]: value });
  }
  return { Name, ...settingsRequest(settings) };
}

async function readTrail(Name: string): Promise<LiveTrail> {
  const { Trail } = await readOrMissing(NAME, () =>
    cloudTrailClient().getTrail({ Name }),
  );
  if (!Trail) throw new ResourceNotFoundError(`${NAME} was not found`);
  return Trail;
}

const liveSettings = (trail: LiveTrail): Settings => ({
  S3BucketName: trail.S3BucketName!,
  S3KeyPrefix: trail.S3KeyPrefix,
  // CloudTrail returns the topic as an ARN. SnsTopicName is deprecated there.
  SnsTopicName: trail.SnsTopicARN ?? trail.SnsTopicName,
  IncludeGlobalServiceEvents: trail.IncludeGlobalServiceEvents,
  IsMultiRegionTrail: trail.IsMultiRegionTrail,
  LogFileValidationEnabled: trail.LogFileValidationEnabled,
  CloudWatchLogsLogGroupArn: trail.CloudWatchLogsLogGroupArn,
  CloudWatchLogsRoleArn: trail.CloudWatchLogsRoleArn,
  KmsKeyId: trail.KmsKeyId,
  IsOrganizationTrail: trail.IsOrganizationTrail,
  RecursiveLogging: trail.RecursiveLogging,
});

const withoutStreams = (arn: string | undefined) => arn?.replace(/:\*$/, "");

/** Two texts can name the same topic or log group. Returns that of the config. */
function inFormOfConfig(live: Settings, params: Params | undefined): Settings {
  const topic = params?.SnsTopicName;
  const group = params?.CloudWatchLogsLogGroupArn;
  const sameTopic =
    topic !== undefined && live.SnsTopicName?.split(":").at(-1) === topic;
  const sameGroup =
    withoutStreams(live.CloudWatchLogsLogGroupArn) === withoutStreams(group);
  return {
    ...live,
    SnsTopicName: sameTopic ? topic : live.SnsTopicName,
    CloudWatchLogsLogGroupArn: sameGroup
      ? group
      : live.CloudWatchLogsLogGroupArn,
  };
}

/** A trail has one kind of selectors, so the other kind replaces it. */
async function observedSelectors(
  TrailName: string,
  params: Params,
): Promise<Partial<Params>> {
  const live = await readOrMissing(NAME, () =>
    cloudTrailClient().getEventSelectors({ TrailName }),
  );
  const basic = inConfigForm(params.EventSelectors, live.EventSelectors);
  const advanced = inConfigForm(
    params.AdvancedEventSelectors,
    live.AdvancedEventSelectors,
  );
  return {
    ...(basic !== undefined && { EventSelectors: basic as EventSelectors }),
    ...(advanced !== undefined && {
      AdvancedEventSelectors: advanced as AdvancedEventSelectors,
    }),
  };
}

const putSelectors = (
  TrailName: string,
  { EventSelectors, AdvancedEventSelectors }: Params,
) =>
  change(() =>
    cloudTrailClient().putEventSelectors(
      AdvancedEventSelectors
        ? { TrailName, AdvancedEventSelectors }
        : { TrailName, EventSelectors: EventSelectors ?? [] },
    ),
  );

const isLogging = async (Name: string): Promise<boolean> => {
  const status = await readOrMissing(NAME, () =>
    cloudTrailClient().getTrailStatus({ Name }),
  );
  return status.IsLogging === true;
};

/** Starts or stops the recording once, then waits until it has an effect. */
async function setLogging(
  Name: string,
  wanted: boolean,
  context: Context,
  done: ResourceOperationContext,
): Promise<void> {
  if ((await isLogging(Name)) === wanted) return;
  const client = cloudTrailClient();
  if (!context?.sent) {
    await change(() =>
      wanted ? client.startLogging({ Name }) : client.stopLogging({ Name }),
    );
  }
  throw waiting(
    `CloudTrail to ${wanted ? "start" : "stop"} the trail ${Name}`,
    context,
    { ...done, sent: true },
  );
}
