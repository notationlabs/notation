// Checking level: untested
import { matchError } from "@notation/blueprints-core";
import type {
  CreateDeliveryStreamInput,
  DescribeDeliveryStreamOutput,
  StartDeliveryStreamEncryptionInput,
  UpdateDestinationInput,
} from "@notation/blueprints-aws-firehose";
import {
  isPlainObject,
  isUnknownAfterApply,
  resource,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import * as v from "valibot";
import { tagsValue } from "src/resources/tags";
import { change, orMissing, readOrMissing } from "src/resources/utils/calls";
import { removedMember } from "src/resources/utils/declared-members";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { isSet } from "src/resources/utils/is-set";
import {
  settingsOfOthers,
  withLiveMembers,
} from "src/resources/utils/live-members";
import { onlyConfigured } from "src/resources/utils/only-configured";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { observedSettings } from "src/resources/utils/settings";
import {
  allTags,
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { explainUnsetSettings } from "src/resources/utils/unset-settings";
import { keepContext, waiting } from "src/resources/utils/wait";
import { amazonDataFirehoseClient } from "./client";
import {
  destinationValues,
  sourceValues,
  values,
  type DestinationName,
  type Destinations,
  type Sources,
} from "./destination-values";

const encryptionValue = v.pipe(
  v.strictObject({
    KeyType: v.picklist(
      values["DeliveryStreamEncryptionConfigurationInput.KeyType"],
    ),
    /** For `CUSTOMER_MANAGED_CMK`. */
    KeyARN: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(512))),
  }),
  v.check(
    ({ KeyType, KeyARN }) =>
      (KeyType === "CUSTOMER_MANAGED_CMK") === (KeyARN !== undefined),
    "Set KeyARN only with, and always with, the KeyType CUSTOMER_MANAGED_CMK",
  ),
);

type Encryption = v.InferOutput<typeof encryptionValue>;

export type AmazonDataFirehoseDeliveryStreamKey = {
  DeliveryStreamName: string;
};

export type AmazonDataFirehoseDeliveryStreamUpdateParams = Destinations & {
  DeliveryStreamEncryptionConfigurationInput?: Encryption;
  Tags?: Tags;
};

export type AmazonDataFirehoseDeliveryStreamCreateParams =
  AmazonDataFirehoseDeliveryStreamKey & {
    DeliveryStreamType?: (typeof values)["DeliveryStreamType"][number];
  } & Sources &
    AmazonDataFirehoseDeliveryStreamUpdateParams;

export type AmazonDataFirehoseDeliveryStreamSchema = {
  Key: AmazonDataFirehoseDeliveryStreamKey;
  CreateParams: AmazonDataFirehoseDeliveryStreamCreateParams;
  UpdateParams: AmazonDataFirehoseDeliveryStreamUpdateParams;
  ReadResult: { DeliveryStreamARN: string };
};

type Params = AmazonDataFirehoseDeliveryStreamUpdateParams;
type Live = DescribeDeliveryStreamOutput["DeliveryStreamDescription"];
type Members = Record<string, unknown>;

const NAME = "AmazonDataFirehoseDeliveryStream";
const DESTINATIONS = Object.keys(destinationValues) as DestinationName[];

const optional = { propertyType: "param", presence: "optional" } as const;
const fixed = { ...optional, immutable: true } as const;

const amazonDataFirehoseDeliveryStreamSchema =
  resource<AmazonDataFirehoseDeliveryStreamSchema>({
    type: "aws/firehose/AmazonDataFirehoseDeliveryStream",
    provider: "@notation/aws/resources/firehose",
    deletes: "records that it hasn't delivered yet",
    requireCreateResult: true,
    untested: true,
  }).defineSchema({
    /**
     * The name of the stream.
     *
     * Constraint: 1 to 64 letters, digits, underscores, periods and hyphens
     */
    DeliveryStreamName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[a-zA-Z0-9_.-]{1,64}$/,
          "Expected 1 to 64 letters, digits, underscores, periods and hyphens",
        ),
      ),
    },
    /** Where the records come from. Firehose uses `DirectPut` if you leave it out. */
    DeliveryStreamType: {
      ...fixed,
      value: v.picklist(values.DeliveryStreamType),
    },
    /** For the type `DirectPut`. */
    DirectPutSourceConfiguration: {
      ...fixed,
      value: sourceValues.DirectPutSourceConfiguration,
    },
    /** For the type `KinesisStreamAsSource`. */
    KinesisStreamSourceConfiguration: {
      ...fixed,
      value: sourceValues.KinesisStreamSourceConfiguration,
    },
    /** For the type `MSKAsSource`. */
    MSKSourceConfiguration: {
      ...fixed,
      value: sourceValues.MSKSourceConfiguration,
    },
    /** For the type `DatabaseAsSource`. */
    DatabaseSourceConfiguration: {
      ...fixed,
      value: sourceValues.DatabaseSourceConfiguration,
    },
    /** Delivers to an S3 bucket. */
    ExtendedS3DestinationConfiguration: {
      ...optional,
      value: destinationValues.ExtendedS3DestinationConfiguration,
    },
    /** Delivers to a table in Redshift. */
    RedshiftDestinationConfiguration: {
      ...optional,
      value: destinationValues.RedshiftDestinationConfiguration,
    },
    /** Delivers to an OpenSearch Service domain, also one that runs Elasticsearch. */
    AmazonopensearchserviceDestinationConfiguration: {
      ...optional,
      value: destinationValues.AmazonopensearchserviceDestinationConfiguration,
    },
    /** Delivers to an OpenSearch Serverless collection. */
    AmazonOpenSearchServerlessDestinationConfiguration: {
      ...optional,
      value:
        destinationValues.AmazonOpenSearchServerlessDestinationConfiguration,
    },
    /** Delivers to Splunk. */
    SplunkDestinationConfiguration: {
      ...optional,
      value: destinationValues.SplunkDestinationConfiguration,
    },
    /** Delivers to an HTTP endpoint. */
    HttpEndpointDestinationConfiguration: {
      ...optional,
      value: destinationValues.HttpEndpointDestinationConfiguration,
    },
    /** Delivers to a table in Snowflake. */
    SnowflakeDestinationConfiguration: {
      ...optional,
      value: destinationValues.SnowflakeDestinationConfiguration,
    },
    /** Delivers to Apache Iceberg tables. */
    IcebergDestinationConfiguration: {
      ...optional,
      value: destinationValues.IcebergDestinationConfiguration,
    },
    /** The key that encrypts the records in the stream. Only for `DirectPut`. */
    DeliveryStreamEncryptionConfigurationInput: {
      ...optional,
      value: encryptionValue,
    },
    /**
     * The tags of the stream.
     *
     * Default: `{}`.
     */
    Tags: { ...optional, default: {}, value: tagsValue },
    /** The ARN of the stream. */
    DeliveryStreamARN: {
      propertyType: "computed",
      presence: "required",
      value: v.string(),
    },
  } as const);

const deliveryStream = amazonDataFirehoseDeliveryStreamSchema.defineOperations({
  create: async (params) => {
    const { Tags, ...settings } = params;
    try {
      await amazonDataFirehoseClient().createDeliveryStream({
        ...settings,
        Tags: tagList(Tags, "Key", "Value"),
      } as CreateDeliveryStreamInput);
    } catch (error) {
      throw mapToStandardCreateError(error);
    }
  },

  // Deploy records the stream before this read, so the wait for a new stream is
  // here. What can't change stays out, because deploy couldn't repair it.
  read: async (key, context, params) => {
    const name = key.DeliveryStreamName;
    const live = await readStream(name);
    const status = live.DeliveryStreamStatus;
    if (status === "CREATING" || status === "DELETING") {
      throw waiting(`the stream ${name}, which is ${status}`, context);
    }
    if (status === "CREATING_FAILED") {
      throw new Error(
        `Firehose couldn't create the stream ${name}. ${reasonOf(live.FailureDescription)}Delete the stream in Firehose, fix the cause, then deploy again.`,
      );
    }
    const wanted = params?.DeliveryStreamEncryptionConfigurationInput;
    return {
      ...key,
      ...observedDestinations(live, params),
      ...(wanted && {
        DeliveryStreamEncryptionConfigurationInput: observedEncryption(
          live,
          wanted,
        ),
      }),
      Tags: await readTags(name),
      DeliveryStreamARN: live.DeliveryStreamARN,
    };
  },

  update: async (key, patch, params, state, context) =>
    keepContext(context, async () => {
      const name = key.DeliveryStreamName;
      const live = await readStream(name);
      if (live.DeliveryStreamStatus !== "ACTIVE") {
        throw waiting(
          `the stream ${name}, which is ${live.DeliveryStreamStatus}`,
          context,
        );
      }
      if (DESTINATIONS.some((destination) => destination in patch)) {
        const before = context?.updatedFrom;
        const updated =
          before === undefined &&
          (await updateDestination(live, params, state));
        if (updated || before === live.VersionId) {
          throw waiting(
            `Firehose to change the destination of ${name}`,
            context,
            { updatedFrom: live.VersionId },
          );
        }
      }
      if ("DeliveryStreamEncryptionConfigurationInput" in patch) {
        await changeEncryption(
          live,
          params.DeliveryStreamEncryptionConfigurationInput,
          // The destination is done, so its version doesn't matter any more.
          { ...context, updatedFrom: context?.updatedFrom ?? "done" },
        );
      }
      if ("Tags" in patch) await setTags(name, params.Tags ?? {});
    }),

  delete: async ({ DeliveryStreamName }, _state, context) =>
    keepContext(context, async () => {
      const live = await orMissing(readStream(DeliveryStreamName));
      if (!live) return;
      const status = live.DeliveryStreamStatus;
      if (context?.deleting && status === "DELETING_FAILED") {
        throw new Error(
          `Firehose couldn't delete the stream ${DeliveryStreamName}. ${reasonOf(live.FailureDescription)}If Firehose can't retire its grant on the KMS key, force the delete in Firehose and revoke the grant in KMS.`,
        );
      }
      // Firehose refuses to delete a stream that it still creates.
      if (
        !context?.deleting &&
        status !== "CREATING" &&
        status !== "DELETING"
      ) {
        const firehose = amazonDataFirehoseClient();
        try {
          await firehose.deleteDeliveryStream({ DeliveryStreamName });
        } catch (error) {
          const known = matchError(error, firehose.deleteDeliveryStream);
          if (known?.kind === "not found") return;
          throw mapToStandardError(error, { known });
        }
        throw waiting(
          `Firehose to delete the stream ${DeliveryStreamName}`,
          context,
          { deleting: true },
        );
      }
      throw waiting(
        `the stream ${DeliveryStreamName}, which is ${status}`,
        context,
      );
    }),

  rejectChange: (previous, desired) =>
    !desired || isUnknownAfterApply(desired)
      ? undefined
      : refusedChange(previous, desired),

  deriveParams: ({ config }) => {
    if (DESTINATIONS.filter((name) => isSet(config, name)).length !== 1) {
      throw new Error(
        `A delivery stream needs exactly one destination. Set one of ${DESTINATIONS.join(", ")}.`,
      );
    }
    return {};
  },
});

/**
 * Untested. Replacement is disabled. Collects records and delivers them in
 * batches to S3, Redshift, OpenSearch, Splunk, Snowflake, Iceberg tables or an
 * HTTP endpoint. Firehose signs in with a secret in Secrets Manager, because a
 * password or a key in the config would end up in the state.
 *
 * Deploy compares only the settings that the config has. An update keeps the
 * others, except in the list of processors, which it sends as a whole.
 *
 * Follows the blueprint `aws/firehose/delivery-stream` at version 1.0.0.
 */
export const AmazonDataFirehoseDeliveryStream = refuseCredentials(
  deliveryStream,
  {
    reason:
      "Notation stores these settings in its state as text. Put the secret into Secrets Manager, and set its ARN in SecretsManagerConfiguration.",
  },
);

export type AmazonDataFirehoseDeliveryStreamInstance = InstanceType<
  typeof AmazonDataFirehoseDeliveryStream
>;

// -- Reads --

const readStream = async (DeliveryStreamName: string): Promise<Live> => {
  const output = await readOrMissing(NAME, () =>
    amazonDataFirehoseClient().describeDeliveryStream({ DeliveryStreamName }),
  );
  return output.DeliveryStreamDescription;
};

const reasonOf = (failure: Live["FailureDescription"]) =>
  failure ? `${failure.Type}: ${failure.Details} ` : "";

/** What a read and an update call a member of a destination. */
const DESCRIBED: Record<string, string> = {
  S3DestinationDescription: "S3Configuration",
  S3BackupDescription: "S3BackupConfiguration",
  VpcConfigurationDescription: "VpcConfiguration",
};
const UPDATED: Record<string, string> = {
  S3Configuration: "S3Update",
  S3BackupConfiguration: "S3BackupUpdate",
};

/** The members that an update can't send. */
const FIXED: { [Name in DestinationName]?: readonly string[] } = {
  AmazonopensearchserviceDestinationConfiguration: [
    "S3BackupMode",
    "VpcConfiguration",
  ],
  AmazonOpenSearchServerlessDestinationConfiguration: [
    "S3BackupMode",
    "VpcConfiguration",
  ],
  SnowflakeDestinationConfiguration: ["SnowflakeVpcConfiguration"],
};

const renamed = (members: Members, names: Record<string, string>): Members =>
  Object.fromEntries(
    Object.entries(members).map(([name, value]) => [
      names[name] ?? name,
      value,
    ]),
  );

/** The live destination with the names of the config, if it is of this type. */
function liveDestination(
  live: Live,
  name: DestinationName,
): Members | undefined {
  const described = live.Destinations[0] as Members | undefined;
  const members = described?.[name.replace(/Configuration$/, "Description")];
  return isPlainObject(members) ? renamed(members, DESCRIBED) : undefined;
}

/** The live settings that config has. A destination of another type is null. */
function observedDestinations(
  live: Live,
  params: Partial<Params> | undefined,
): Destinations {
  return Object.fromEntries(
    DESTINATIONS.flatMap((name) => {
      const config = params?.[name] as Members | undefined;
      if (!config) return [];
      const members = liveDestination(live, name);
      return [[name, members ? observed(name, members, config) : null]];
    }),
  );
}

function observed(
  name: DestinationName,
  live: Members,
  config: Members,
): Members {
  const settings = observedSettings<Members>(
    Object.keys(config),
    { ...live, ...withoutFilledIn(live, config) },
    config,
  );
  // An update couldn't repair these.
  for (const member of FIXED[name] ?? []) {
    if (config[member] !== undefined) settings[member] = config[member];
  }
  return settings;
}

type Processor = {
  Type: string;
  Parameters?: { ParameterName: string; ParameterValue: string }[];
};

/**
 * Leaves out the parameters of a processor that config doesn't have, because
 * Firehose can add those of a Lambda function with their defaults.
 */
function withoutFilledIn(live: Members, config: Members): Members {
  type Processing = { Processors?: Processor[] } | undefined;
  const processing = live.ProcessingConfiguration as Processing;
  const wanted = (config.ProcessingConfiguration as Processing)?.Processors;
  if (!processing?.Processors || !wanted) return {};
  const Processors = processing.Processors.map((processor, index) => {
    const own = wanted[index];
    if (own?.Type !== processor.Type || !own.Parameters) return processor;
    const names = own.Parameters.map(({ ParameterName }) => ParameterName);
    const Parameters = processor.Parameters?.filter(({ ParameterName }) =>
      names.includes(ParameterName),
    );
    return { ...processor, Parameters };
  });
  return { ProcessingConfiguration: { ...processing, Processors } };
}

/** The live encryption, or null if it is off or couldn't be turned on. */
function observedEncryption(live: Live, wanted: Encryption): Encryption {
  const encryption = live.DeliveryStreamEncryptionConfiguration;
  const isOn =
    encryption?.Status === "ENABLED" || encryption?.Status === "ENABLING";
  return (
    isOn
      ? onlyConfigured(
          { KeyType: encryption.KeyType, KeyARN: encryption.KeyARN },
          wanted,
        )
      : null
  ) as Encryption;
}

// -- Changes --

const MANAGED_OPENSEARCH = "AmazonopensearchserviceDestinationConfiguration";
const destinationOf = (params: Partial<Params>) =>
  DESTINATIONS.find((name) => params[name] != null);

/** Each of these replaces the other, so neither counts as removed. */
const ENCRYPTION = ["", "S3Configuration.", "S3BackupConfiguration."].flatMap(
  (path) =>
    ["NoEncryptionConfig", "KMSEncryptionConfig"].map(
      (kind) => `${path}EncryptionConfiguration.${kind}`,
    ),
);

/** Why Firehose can't make a change, or might not make it. */
function refusedChange(
  previous: Partial<Params>,
  desired: Params,
): string | undefined {
  const name = destinationOf(desired);
  const before = destinationOf(previous);
  if (!name || !before || isUnknownAfterApply(desired[name])) return undefined;
  const wanted = desired[name] as Members;
  const second =
    "Declare a second stream with another resource ID and DeliveryStreamName.";
  if (name !== before) {
    if (name === MANAGED_OPENSEARCH || before === MANAGED_OPENSEARCH) {
      return `Firehose can't change the destination of a stream from or to an OpenSearch Service domain. ${second}`;
    }
    const member = FIXED[name]?.find((fixed) => wanted[fixed] !== undefined);
    return member
      ? `Firehose takes ${member} of ${name} only when it creates a stream. ${second}`
      : undefined;
  }
  const old = previous[name] as Members;
  for (const member of FIXED[name] ?? []) {
    if (isUnknownAfterApply(wanted[member])) continue;
    if (!sameValue(old[member], wanted[member])) {
      return `Firehose can't change ${member} of ${name}. Keep it. ${second}`;
    }
  }
  const removed = removedMember(old, wanted, { resets: ENCRYPTION });
  return removed
    ? `Firehose keeps what an update leaves out, so deploy can't remove ${removed} from ${name}. Set the value that you want instead.`
    : undefined;
}

/** Returns false if the destination already has the settings of config. */
async function updateDestination(
  live: Live,
  params: Params,
  previous: Partial<Params>,
): Promise<boolean> {
  const name = destinationOf(params);
  const destination = live.Destinations[0];
  if (!name || !destination) {
    throw new Error(
      `Firehose returned no destination for the stream ${live.DeliveryStreamName}`,
    );
  }
  const wanted = params[name] as Members;
  const sent = membersToSend(
    name,
    liveDestination(live, name),
    previous[name] as Members | undefined,
    wanted,
  );
  if (Object.keys(sent).length === 0) return false;
  // An Iceberg destination has the same name for its bucket in each call.
  const names = name === "IcebergDestinationConfiguration" ? {} : UPDATED;
  try {
    await amazonDataFirehoseClient().updateDestination({
      DeliveryStreamName: live.DeliveryStreamName,
      CurrentDeliveryStreamVersionId: live.VersionId,
      DestinationId: destination.DestinationId,
      [name.replace(/Configuration$/, "Update")]: renamed(sent, names),
    } as UpdateDestinationInput);
  } catch (error) {
    throw explainUnsetSettings(
      mapToStandardError(error),
      settingsOfOthers(sent, wanted, name),
    );
  }
  return true;
}

/**
 * Returns the members that differ, because Firehose keeps the others. It isn't
 * known whether it also keeps what is missing inside an object, so each object
 * is sent with the live settings that config never had.
 *
 * A destination of another type needs all of its settings.
 */
function membersToSend(
  name: DestinationName,
  live: Members | undefined,
  previous: Members | undefined,
  wanted: Members,
): Members {
  if (!live) return wanted;
  const current = observed(name, live, wanted);
  return Object.fromEntries(
    Object.entries(wanted).flatMap(([member, value]) => {
      if (value === undefined || FIXED[name]?.includes(member)) return [];
      const same =
        sameValue(current[member], value) &&
        (!previous || sameValue(previous[member], value));
      if (same) return [];
      // It is either a key or no encryption, so a live one can't be added.
      if (member === "EncryptionConfiguration") return [[member, value]];
      const merged = withLiveMembers<unknown>(
        live[member],
        previous?.[member],
        value,
      );
      const encryption = (value as Members | null)?.EncryptionConfiguration;
      return [
        [
          member,
          encryption
            ? {
                ...(merged as Members),
                EncryptionConfiguration: encryption,
              }
            : merged,
        ],
      ];
    }),
  );
}

/** Starts or stops the encryption once, and waits until Firehose has done it. */
async function changeEncryption(
  live: Live,
  wanted: Encryption | undefined,
  context: ResourceOperationContext,
): Promise<void> {
  const { DeliveryStreamName } = live;
  const reason = `Firehose to change the encryption of ${DeliveryStreamName}`;
  const encryption = live.DeliveryStreamEncryptionConfiguration;
  const status = encryption?.Status ?? "DISABLED";
  if (!context.encrypting) {
    if (status === "ENABLING" || status === "DISABLING") {
      throw waiting(reason, context);
    }
    const firehose = amazonDataFirehoseClient();
    await change<unknown>(() =>
      wanted
        ? firehose.startDeliveryStreamEncryption({
            DeliveryStreamName,
            DeliveryStreamEncryptionConfigurationInput: wanted,
          } as StartDeliveryStreamEncryptionInput)
        : firehose.stopDeliveryStreamEncryption({ DeliveryStreamName }),
    );
    throw waiting(reason, context, { encrypting: true });
  }
  if (status === "ENABLING_FAILED" || status === "DISABLING_FAILED") {
    throw new Error(
      `Firehose reports ${status} for the encryption of the stream ${DeliveryStreamName}. ${reasonOf(encryption?.FailureDescription)}Fix the cause, then deploy again.`,
    );
  }
  const isDone = wanted
    ? status === "ENABLED" &&
      sameValue(observedEncryption(live, wanted), wanted)
    : status === "DISABLED";
  if (!isDone) throw waiting(reason, context);
}

const readTags = (DeliveryStreamName: string): Promise<Tags> =>
  allTags(async (ExclusiveStartTagKey) => {
    const { Tags, HasMoreTags } = await readOrMissing(NAME, () =>
      amazonDataFirehoseClient().listTagsForDeliveryStream({
        DeliveryStreamName,
        ExclusiveStartTagKey,
      }),
    );
    return {
      tags: tagsOfList(Tags, "Key", "Value"),
      next: HasMoreTags ? Tags?.at(-1)?.Key : undefined,
    };
  });

async function setTags(
  DeliveryStreamName: string,
  wanted: Tags,
): Promise<void> {
  const firehose = amazonDataFirehoseClient();
  const current = await readTags(DeliveryStreamName);
  await change(() =>
    replaceTags(current, wanted, {
      untag: (TagKeys) =>
        firehose.untagDeliveryStream({ DeliveryStreamName, TagKeys }),
      tag: (tags) =>
        firehose.tagDeliveryStream({
          DeliveryStreamName,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}
