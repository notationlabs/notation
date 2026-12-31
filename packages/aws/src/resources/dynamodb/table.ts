// Checking level: core
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { values } from "@notation/blueprints-aws-dynamodb/table";
import { dynamoDbClient } from "src/resources/utils/aws-clients";
import {
  mapToCreatedError,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { toTagList } from "src/resources/tags";
import { AwsSchema } from "src/resources/utils/types";
import { nameBase } from "src/id";
import {
  hasKeyTypes,
  nextChange,
  hasSameShape,
  readPointInTimeRecovery,
  readTable,
  readTags,
  readTimeToLive,
  settle,
  toStream,
  type TableDescription,
} from "src/resources/dynamodb-table-changes";

type Capacity = { ReadCapacityUnits: number; WriteCapacityUnits: number };

type KeyElement = { AttributeName: string; KeyType: "HASH" | "RANGE" };

export type LocalSecondaryIndex = {
  IndexName: string;
  KeySchema: KeyElement[];
  Projection:
    | { ProjectionType: "ALL" | "KEYS_ONLY" }
    | { ProjectionType: "INCLUDE"; NonKeyAttributes: string[] };
};

export type GlobalSecondaryIndex = LocalSecondaryIndex & {
  /** Required when `BillingMode` is `PROVISIONED`, and refused otherwise. */
  ProvisionedThroughput?: Capacity;
};

export type TableUpdateParams = {
  AttributeDefinitions: {
    AttributeName: string;
    AttributeType: "S" | "N" | "B";
  }[];
  BillingMode: "PROVISIONED" | "PAY_PER_REQUEST";
  ProvisionedThroughput?: Capacity;
  GlobalSecondaryIndexes?: GlobalSecondaryIndex[];
  StreamSpecification?:
    | {
        StreamEnabled: true;
        StreamViewType:
          "KEYS_ONLY" | "NEW_IMAGE" | "OLD_IMAGE" | "NEW_AND_OLD_IMAGES";
      }
    | { StreamEnabled: false };
  SSESpecification?:
    { Enabled: true; KMSMasterKeyId?: string } | { Enabled: false };
  TableClass?: "STANDARD" | "STANDARD_INFREQUENT_ACCESS";
  DeletionProtectionEnabled?: boolean;
  TimeToLiveSpecification?:
    { Enabled: true; AttributeName: string } | { Enabled: false };
  PointInTimeRecoverySpecification?:
    | { PointInTimeRecoveryEnabled: true; RecoveryPeriodInDays?: number }
    | { PointInTimeRecoveryEnabled: false };
  Tags?: Record<string, string>;
};

export type TableParams = TableUpdateParams & {
  TableName: string;
  KeySchema: KeyElement[];
  LocalSecondaryIndexes?: LocalSecondaryIndex[];
};

export type TableSchema = AwsSchema<{
  Key: { TableName: string };
  CreateParams: TableParams;
  UpdateParams: TableUpdateParams;
  ReadResult: Partial<TableUpdateParams> & {
    TableArn: string;
    LatestStreamArn?: string;
  };
}>;

const table = resource<TableSchema>({
  type: "aws/dynamodb/Table",
  provider: "@notation/aws/resources",
  deletes: "items",
  // A table with the name can hold someone else's items, so an interrupted
  // create never gives deploy the right to take it over or delete it.
  requireCreateResult: true,
  // DescribeTable is eventually consistent, and the blueprint doesn't say for
  // how long after an update. A tag change takes a few seconds to appear.
  readLag: 60,
});

const attributeName = v.pipe(v.string(), v.minLength(1), v.maxLength(255));

/** Partition keys, followed by sort keys. */
const keySchema = (most: number) =>
  v.pipe(
    v.array(
      v.object({
        AttributeName: attributeName,
        KeyType: v.picklist(values["KeySchema[].KeyType"]),
      }),
    ),
    v.check((keys) => {
      const partition = keys.filter(({ KeyType }) => KeyType === "HASH").length;
      return (
        partition >= 1 &&
        partition <= most &&
        keys.length - partition <= most &&
        keys.slice(0, partition).every(({ KeyType }) => KeyType === "HASH")
      );
    }, `Expected 1 to ${most} HASH elements, followed by at most ${most} RANGE elements`),
  );

const capacity = v.object({
  ReadCapacityUnits: v.pipe(v.number(), v.integer(), v.minValue(1)),
  WriteCapacityUnits: v.pipe(v.number(), v.integer(), v.minValue(1)),
});

const indexName = v.pipe(
  v.string(),
  v.regex(
    /^[a-zA-Z0-9_.-]{3,255}$/,
    "Expected 3 to 255 letters, digits and _ . -",
  ),
);

const projection = v.variant("ProjectionType", [
  v.strictObject({ ProjectionType: v.picklist(["ALL", "KEYS_ONLY"]) }),
  v.strictObject({
    ProjectionType: v.literal("INCLUDE"),
    NonKeyAttributes: v.pipe(
      v.array(attributeName),
      v.minLength(1),
      v.maxLength(20),
    ),
  }),
]);

const tableSchema = table.defineSchema({
  TableName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.string(),
    // [a-zA-Z0-9_.-]
    physicalName: { maxLength: 255, base: nameBase },
  },
  TableArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /**
   * The newest stream. It changes when a stream is enabled, and stays after
   * the stream is disabled.
   */
  LatestStreamArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  /**
   * The types of the attributes that the keys of the table and its indexes
   * use, and of no others.
   */
  AttributeDefinitions: {
    propertyType: "param",
    presence: "required",
    value: v.array(
      v.object({
        AttributeName: attributeName,
        AttributeType: v.picklist(
          values["AttributeDefinitions[].AttributeType"],
        ),
      }),
    ),
  },
  /** The partition key, and optionally a sort key. */
  KeySchema: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: keySchema(1),
  },
  /** Indexes with the partition key of the table and another sort key. */
  LocalSecondaryIndexes: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(
      v.array(
        v.object({
          IndexName: indexName,
          KeySchema: keySchema(1),
          Projection: projection,
        }),
      ),
      v.minLength(1),
      v.maxLength(5),
    ),
  },
  /** `PAY_PER_REQUEST` is on-demand capacity. */
  BillingMode: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(values.BillingMode),
  },
  /**
   * Required when `BillingMode` is `PROVISIONED`, and refused otherwise.
   * Deploy sends it only when it changes in config.
   */
  ProvisionedThroughput: {
    propertyType: "param",
    presence: "optional",
    value: capacity,
  },
  /** Indexes with their own keys. */
  GlobalSecondaryIndexes: {
    propertyType: "param",
    presence: "optional",
    value: v.array(
      v.object({
        IndexName: indexName,
        KeySchema: keySchema(4),
        Projection: projection,
        ProvisionedThroughput: v.optional(capacity),
      }),
    ),
  },
  /** A stream of the changes to items. A new view type makes a new stream. */
  StreamSpecification: {
    propertyType: "param",
    presence: "optional",
    value: v.variant("StreamEnabled", [
      v.strictObject({
        StreamEnabled: v.literal(true),
        StreamViewType: v.picklist(
          values["StreamSpecification.StreamViewType"],
        ),
      }),
      v.strictObject({ StreamEnabled: v.literal(false) }),
    ]),
  },
  /**
   * `Enabled: true` encrypts the table with a KMS key, by default the AWS
   * managed key. `Enabled: false` uses a key that AWS owns.
   */
  SSESpecification: {
    propertyType: "param",
    presence: "optional",
    value: v.variant("Enabled", [
      v.strictObject({
        Enabled: v.literal(true),
        // DynamoDB takes aliases and IDs too, and returns the key's ARN.
        KMSMasterKeyId: v.optional(
          v.pipe(
            v.string(),
            v.regex(
              /^arn:[a-z-]+:kms:[a-z0-9-]+:\d{12}:key\/[a-zA-Z0-9-]+$/,
              "Expected the ARN of a KMS key, not an alias or a key ID",
            ),
          ),
        ),
      }),
      v.strictObject({ Enabled: v.literal(false) }),
    ]),
  },
  /** DynamoDB allows two changes in 30 days. */
  TableClass: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.TableClass),
  },
  /** While it is true, deploy and destroy can't delete the table. */
  DeletionProtectionEnabled: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /**
   * Deletes each item some time after the time in one of its attributes, in
   * epoch seconds. DynamoDB allows one change an hour.
   */
  TimeToLiveSpecification: {
    propertyType: "param",
    presence: "optional",
    value: v.variant("Enabled", [
      v.strictObject({
        Enabled: v.literal(true),
        AttributeName: attributeName,
      }),
      v.strictObject({ Enabled: v.literal(false) }),
    ]),
  },
  /** Keeps up to 35 days of history that the table can be restored from. */
  PointInTimeRecoverySpecification: {
    propertyType: "param",
    presence: "optional",
    value: v.variant("PointInTimeRecoveryEnabled", [
      v.strictObject({
        PointInTimeRecoveryEnabled: v.literal(true),
        RecoveryPeriodInDays: v.optional(
          v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(35)),
        ),
      }),
      v.strictObject({ PointInTimeRecoveryEnabled: v.literal(false) }),
    ]),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.record(
        v.pipe(
          v.string(),
          v.regex(
            /^(?!aws:)[\p{L}\p{Z}\p{N}_.:/=+\-@]{1,128}$/iu,
            "Expected a tag key of 1 to 128 letters, digits, spaces and _ . : / = + - @ that doesn't start with aws:",
          ),
        ),
        v.pipe(v.string(), v.maxLength(256)),
      ),
      v.maxEntries(50, "Expected at most 50 tags"),
    ),
  },
} as const);

/**
 * A DynamoDB table with its indexes, stream, encryption, expiry (TTL),
 * point-in-time recovery, deletion protection and tags. Deploy generates its
 * name. Create fails when a table has the name, and deploy doesn't take it
 * over.
 *
 * Deploy reads and changes an optional setting only once config sets it. A
 * setting that config then removes goes back to DynamoDB's default, except
 * point-in-time recovery, which config must turn off.
 *
 * Follows the blueprints `aws/dynamodb/table` at version 1.3.1,
 * `aws/dynamodb/time-to-live` at version 1.2.0,
 * `aws/dynamodb/continuous-backups` at version 1.1.0 and
 * `aws/dynamodb/tags` at version 1.1.0.
 */
export const Table = tableSchema.defineOperations({
  // CreateTable can't set expiry or point-in-time recovery, so create sets
  // them once the table is active. `Created` tells a later attempt that the
  // table exists.
  create: async (params, context) => {
    const { TableName } = params;
    if (!context?.Created) {
      if (await exists(TableName)) {
        throw new Error(tableExistsMessage(TableName));
      }
      const dynamodb = dynamoDbClient();
      try {
        await dynamodb.createTable(toCreateRequest(params));
      } catch (error) {
        const known = matchError(error, dynamodb.createTable);
        // The table wasn't there a moment ago. The SDK sends the request
        // again when an answer is lost, so this deploy may have made it.
        if (known?.kind === "already exists") {
          throw new ResourceCreationUnknownError(
            tableExistsMessage(TableName),
            { cause: error },
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
    }
    const names = (
      ["TimeToLiveSpecification", "PointInTimeRecoverySpecification"] as const
    ).filter((name) => params[name] !== undefined);
    try {
      await settle(
        (sent) => nextChange({ names, params, previous: {}, sent }),
        context,
        { created: true },
      );
    } catch (error) {
      if (ResourceOperationPendingError.is(error)) throw error;
      throw mapToCreatedError(
        new Error(
          `Deploy created the table ${TableName} but couldn't finish its settings: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        ),
      );
    }
  },

  // KeySchema and LocalSecondaryIndexes are left out, because a difference in
  // them would replace the table. ProvisionedThroughput is left out, because
  // Application Auto Scaling changes it, and setting it back could throttle
  // live traffic. AttributeDefinitions is left out, because an index that
  // config doesn't manage adds to it. A type that differs counts as a
  // difference of the index that uses it.
  read: async ({ TableName }, _context, params) => {
    const live = await readTable(TableName);
    if (live.TableStatus === "CREATING" || live.TableStatus === "DELETING") {
      throw new ResourceOperationPendingError(
        `Waiting for the table ${TableName}, which is ${live.TableStatus}`,
        { retryAfterMs: 3_000 },
      );
    }
    // A setting that config doesn't set isn't read, so that another team can
    // manage it.
    const managed = (name: keyof TableUpdateParams) =>
      !params || params[name] !== undefined;
    return {
      TableName,
      TableArn: live.TableArn,
      LatestStreamArn: live.LatestStreamArn,
      BillingMode: live.BillingModeSummary?.BillingMode ?? "PROVISIONED",
      ...(managed("GlobalSecondaryIndexes") && {
        GlobalSecondaryIndexes: toIndexes(live, params),
      }),
      ...(managed("StreamSpecification") && {
        StreamSpecification: toStream(live),
      }),
      ...(managed("SSESpecification") && {
        SSESpecification: toEncryption(live, params?.SSESpecification),
      }),
      ...(managed("TableClass") && {
        TableClass: live.TableClassSummary?.TableClass ?? "STANDARD",
      }),
      ...(managed("DeletionProtectionEnabled") && {
        DeletionProtectionEnabled: live.DeletionProtectionEnabled,
      }),
      ...(managed("TimeToLiveSpecification") && {
        TimeToLiveSpecification: await readTimeToLive(TableName),
      }),
      ...(managed("PointInTimeRecoverySpecification") && {
        PointInTimeRecoverySpecification: toRecovery(
          await readPointInTimeRecovery(TableName),
          params?.PointInTimeRecoverySpecification,
        ),
      }),
      ...(managed("Tags") && { Tags: await readTags(live.TableArn) }),
    };
  },

  update: async ({ TableName }, patch, params, state, context) => {
    const names = Object.keys(patch) as (keyof TableUpdateParams)[];
    await settle(
      (sent) =>
        nextChange({
          names,
          params: { ...params, TableName },
          previous: state,
          sent,
        }),
      context,
    );
  },

  // DeleteTable refuses a table that is already being deleted as in use, so
  // an attempt that didn't get an answer can send it again.
  delete: async ({ TableName }, _state, context) => {
    const dynamodb = dynamoDbClient();
    if (!context?.Deleting) {
      try {
        await dynamodb.deleteTable({ TableName });
      } catch (error) {
        const known = matchError(error, dynamodb.deleteTable);
        if (known?.kind === "not found") return;
        if (known?.kind === "refused") {
          throw new ResourceDeletionRefusedError(
            `DynamoDB refused to delete the table ${TableName}: ${(error as Error).message} If the table has deletion protection, set DeletionProtectionEnabled to false and deploy, then try again.`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
    }
    await settle(
      async () =>
        (await exists(TableName))
          ? {
              id: "delete",
              waitingFor: `Waiting for DynamoDB to delete the table ${TableName}`,
            }
          : undefined,
      { ...context, Deleting: true },
    );
  },

  rejectChange: (previous, desired, { replace, requested }) => {
    if ((replace || !desired) && previous.DeletionProtectionEnabled) {
      return `The table ${previous.TableName} has deletion protection, and this change would delete it. Set DeletionProtectionEnabled to false and deploy, then make the change.`;
    }
    if (replace) {
      const message =
        "Replacing this table deletes it with its items, and the new table starts empty. To keep the items, declare a second table with another ID and copy them.";
      return requested
        ? message
        : `${message} To lose them, run \`notation plan\` with --replace and --override-loss-protection.`;
    }
    if (!desired) return undefined;
    return (
      rejectKeyTypeChange(previous, desired) ??
      rejectTimeToLiveRename(previous, desired) ??
      rejectRecoveryRemoval(previous, desired)
    );
  },

  deriveParams: ({ config }) => {
    checkConfig(config);
    return {};
  },
});

export type TableInstance = InstanceType<typeof Table>;

const tableExistsMessage = (name: string) =>
  `A DynamoDB table named ${name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the table. Check the table and its items in DynamoDB. Delete it and deploy again only if it is yours and you don't need its items.`;

async function exists(TableName: string): Promise<boolean> {
  try {
    await readTable(TableName);
    return true;
  } catch (error) {
    if (ResourceNotFoundError.is(error)) return false;
    throw error;
  }
}

/** Leaves out what is off, as a new table has it off. */
function toCreateRequest(params: TableParams) {
  const {
    GlobalSecondaryIndexes: indexes = [],
    StreamSpecification: stream,
    SSESpecification: encryption,
    Tags = {},
  } = params;
  return {
    TableName: params.TableName,
    AttributeDefinitions: params.AttributeDefinitions,
    KeySchema: params.KeySchema,
    BillingMode: params.BillingMode,
    ProvisionedThroughput: params.ProvisionedThroughput,
    LocalSecondaryIndexes: params.LocalSecondaryIndexes,
    TableClass: params.TableClass,
    DeletionProtectionEnabled: params.DeletionProtectionEnabled,
    ...(indexes.length > 0 && { GlobalSecondaryIndexes: indexes }),
    ...(stream?.StreamEnabled && { StreamSpecification: stream }),
    ...(encryption?.Enabled && {
      SSESpecification: { ...encryption, SSEType: "KMS" as const },
    }),
    ...(Object.keys(Tags).length > 0 && { Tags: toTagList(Tags) }),
  };
}

/**
 * The global indexes as config writes them. An index that matches config is
 * returned as config has it, so that the order of a list and a capacity that
 * auto scaling changed don't count as drift. An index whose key attributes
 * have other types than in config is left out, as if it were missing.
 */
function toIndexes(
  live: TableDescription,
  params: Partial<TableParams> | undefined,
): GlobalSecondaryIndex[] {
  const wanted = Array.isArray(params?.GlobalSecondaryIndexes)
    ? params.GlobalSecondaryIndexes
    : [];
  const position = (name: string) => {
    const index = wanted.findIndex(({ IndexName }) => IndexName === name);
    return index === -1 ? wanted.length : index;
  };
  return (live.GlobalSecondaryIndexes ?? [])
    .filter(({ IndexStatus }) => IndexStatus !== "DELETING")
    .flatMap((index) => {
      const match = wanted.find((entry) => hasSameShape(index, entry));
      if (match) {
        return hasKeyTypes(live, match, params?.AttributeDefinitions)
          ? [match]
          : [];
      }
      return [
        {
          IndexName: index.IndexName,
          KeySchema: index.KeySchema,
          Projection: index.Projection,
        } as GlobalSecondaryIndex,
      ];
    })
    .sort(
      (a, b) =>
        position(a.IndexName) - position(b.IndexName) ||
        (a.IndexName < b.IndexName ? -1 : 1),
    );
}

/**
 * Leaves out the key when config doesn't name one, because a read can't tell
 * the AWS managed key from another key.
 */
function toEncryption(
  { SSEDescription }: TableDescription,
  wanted: TableParams["SSESpecification"],
): NonNullable<TableParams["SSESpecification"]> {
  if (
    !SSEDescription ||
    SSEDescription.Status === "DISABLED" ||
    SSEDescription.Status === "DISABLING"
  ) {
    return { Enabled: false };
  }
  return wanted?.Enabled && wanted.KMSMasterKeyId === undefined
    ? { Enabled: true }
    : { Enabled: true, KMSMasterKeyId: SSEDescription.KMSMasterKeyArn };
}

/**
 * Leaves out the recovery period when config doesn't set one, so that a period
 * that was changed outside Notation isn't drift.
 */
function toRecovery(
  live: Awaited<ReturnType<typeof readPointInTimeRecovery>>,
  wanted: TableParams["PointInTimeRecoverySpecification"],
): NonNullable<TableParams["PointInTimeRecoverySpecification"]> {
  if (!live.enabled) return { PointInTimeRecoveryEnabled: false };
  return wanted?.PointInTimeRecoveryEnabled &&
    wanted.RecoveryPeriodInDays === undefined
    ? { PointInTimeRecoveryEnabled: true }
    : { PointInTimeRecoveryEnabled: true, RecoveryPeriodInDays: live.period };
}

type Config = Partial<TableParams>;

/** The value, or undefined while plan doesn't know it. */
const knownValue = <T>(value: T | undefined): T | undefined =>
  isUnknownAfterApply(value) ? undefined : value;

/** DynamoDB can't change the type of a key attribute of a table. */
function rejectKeyTypeChange(
  previous: Config,
  desired: Config,
): string | undefined {
  const before = knownValue(previous.AttributeDefinitions) ?? [];
  const after = knownValue(desired.AttributeDefinitions) ?? [];
  const fixed = [
    ...(knownValue(desired.KeySchema) ?? []),
    ...(knownValue(desired.LocalSecondaryIndexes) ?? []).flatMap(
      (index) => index.KeySchema,
    ),
  ];
  for (const { AttributeName } of fixed) {
    const typeIn = (definitions: typeof before) =>
      definitions.find((entry) => entry.AttributeName === AttributeName)
        ?.AttributeType;
    const [from, to] = [typeIn(before), typeIn(after)];
    if (from && to && from !== to) {
      return `The type of the key attribute ${AttributeName} can't change from ${from} to ${to}. Declare a second table with another ID and copy the items to it.`;
    }
  }
  return undefined;
}

/** DynamoDB allows one change an hour, and a new attribute needs two. */
function rejectTimeToLiveRename(
  previous: Config,
  desired: Config,
): string | undefined {
  const before = previous.TimeToLiveSpecification;
  const after = knownValue(desired.TimeToLiveSpecification);
  if (
    !before?.Enabled ||
    !after?.Enabled ||
    isUnknownAfterApply(after.AttributeName) ||
    before.AttributeName === after.AttributeName
  ) {
    return undefined;
  }
  return `The attribute of TimeToLiveSpecification can't change from ${before.AttributeName} to ${after.AttributeName} in one deploy, because DynamoDB allows one change an hour. Deploy { Enabled: false } first, and the new attribute an hour later.`;
}

/** Turning recovery off loses the history, so config has to ask for it. */
function rejectRecoveryRemoval(
  previous: Config,
  desired: Config,
): string | undefined {
  return previous.PointInTimeRecoverySpecification
    ?.PointInTimeRecoveryEnabled &&
    desired.PointInTimeRecoverySpecification === undefined
    ? "PointInTimeRecoverySpecification can't be removed while recovery is on. To turn recovery off and lose the history, set { PointInTimeRecoveryEnabled: false }."
    : undefined;
}

/** Refuses at plan what DynamoDB would refuse partway through an update. */
function checkConfig(config: Config): void {
  const {
    AttributeDefinitions: definitions = [],
    KeySchema: keys = [],
    LocalSecondaryIndexes: local = [],
    GlobalSecondaryIndexes: global = [],
  } = config;

  const used = new Set(
    [{ KeySchema: keys }, ...local, ...global].flatMap((entry) =>
      entry.KeySchema.map(({ AttributeName }) => AttributeName),
    ),
  );
  const defined = definitions.map(({ AttributeName }) => AttributeName);
  const missing = [...used].filter((name) => !defined.includes(name));
  const extra = defined.filter(
    (name, i) => !used.has(name) || defined.indexOf(name) !== i,
  );
  if (missing.length > 0) {
    throw new Error(
      `AttributeDefinitions needs the type of ${missing.join(", ")}, which a key uses.`,
    );
  }
  if (extra.length > 0) {
    throw new Error(
      `AttributeDefinitions must have each key attribute once and no other attributes. Remove ${extra.join(", ")}.`,
    );
  }

  const names = [...local, ...global].map(({ IndexName }) => IndexName);
  const repeated = names.find((name, i) => names.indexOf(name) !== i);
  if (repeated) throw new Error(`Two indexes have the name ${repeated}.`);

  const provisioned = config.BillingMode === "PROVISIONED";
  for (const [owner, capacity] of [
    ["The table", config.ProvisionedThroughput],
    ...global.map(
      (index) =>
        [`The index ${index.IndexName}`, index.ProvisionedThroughput] as const,
    ),
  ] as const) {
    if (provisioned && !capacity) {
      throw new Error(
        `${owner} needs ProvisionedThroughput, because BillingMode is PROVISIONED.`,
      );
    }
    if (!provisioned && capacity) {
      throw new Error(
        `${owner} can't have ProvisionedThroughput, because BillingMode is PAY_PER_REQUEST.`,
      );
    }
  }
}
