// Checking level: untested
import * as v from "valibot";
import {
  containsUnknownAfterApply,
  isPlainObject,
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import type {
  CreateTableInput,
  GetTableAutoScalingSettingsOutput,
  GetTableOutput,
  UpdateTableInput,
} from "@notation/blueprints-aws-keyspaces";
import { orMissing } from "src/resources/utils/calls";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import { tagTarget, type Tags } from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { keyspacesClient } from "./client";
import { KeyspacesKeyspace } from "./keyspaces-keyspace";
import { KeyspacesUserDefinedType } from "./keyspaces-user-defined-type";
import {
  calls,
  create,
  keyspacesName,
  keyspacesTags,
  liveTags,
  regionName,
  updateTags,
} from "./shared";

const values = (
  await optionalPackage(
    "keyspaces",
    () => import("@notation/blueprints-aws-keyspaces/table"),
  )
).values;

const whole = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

const status = <const Status extends string[]>(...names: Status) =>
  v.strictObject({ status: v.picklist(names) });

const named = v.strictObject({ name: keyspacesName });

const scaling = v.pipe(
  v.strictObject({
    /** `false` turns auto scaling on, and `true` turns it off. */
    autoScalingDisabled: v.boolean(),
    minimumUnits: v.optional(whole(1)),
    maximumUnits: v.optional(whole(1)),
    scalingPolicy: v.optional(
      v.strictObject({
        targetTrackingScalingPolicyConfiguration: v.strictObject({
          /** In percent. */
          targetValue: v.pipe(v.number(), v.minValue(20), v.maxValue(90)),
          disableScaleIn: v.optional(v.boolean()),
          /** In seconds. */
          scaleInCooldown: v.optional(whole(0)),
          /** In seconds. */
          scaleOutCooldown: v.optional(whole(0)),
        }),
      }),
    ),
  }),
  v.check(
    (value) =>
      value.autoScalingDisabled ||
      (value.minimumUnits !== undefined &&
        value.maximumUnits !== undefined &&
        value.scalingPolicy !== undefined),
    "Expected minimumUnits, maximumUnits and scalingPolicy, because autoScalingDisabled is false",
  ),
);

const settings = {
  CapacitySpecification: v.variant("throughputMode", [
    v.strictObject({ throughputMode: v.literal("PAY_PER_REQUEST") }),
    v.strictObject({
      throughputMode: v.literal("PROVISIONED"),
      readCapacityUnits: whole(1),
      writeCapacityUnits: whole(1),
    }),
  ]),
  EncryptionSpecification: v.variant("type", [
    v.strictObject({ type: v.literal("AWS_OWNED_KMS_KEY") }),
    v.strictObject({
      type: v.literal("CUSTOMER_MANAGED_KMS_KEY"),
      kmsKeyIdentifier: v.pipe(
        v.string(),
        v.regex(/^arn:[^:]+:kms:/, "Expected the ARN of a KMS key"),
      ),
    }),
  ]),
  PointInTimeRecovery: status("ENABLED", "DISABLED"),
  Ttl: status("ENABLED"),
  DefaultTimeToLive: whole(0, 630_720_000),
  ClientSideTimestamps: status("ENABLED"),
  AutoScalingSpecification: v.strictObject({
    readCapacityAutoScaling: v.optional(scaling),
    writeCapacityAutoScaling: v.optional(scaling),
  }),
  ReplicaSpecifications: v.pipe(
    v.array(
      v.strictObject({
        region: regionName,
        readCapacityUnits: v.optional(whole(1)),
        readCapacityAutoScaling: v.optional(scaling),
      }),
    ),
    v.minLength(1),
    v.check(
      (list) => new Set(list.map((entry) => entry.region)).size === list.length,
      "Expected each Region once",
    ),
  ),
  CdcSpecification: v.variant("status", [
    v.strictObject({ status: v.literal("DISABLED") }),
    v.strictObject({
      status: v.literal("ENABLED"),
      viewType: v.optional(v.picklist(values["cdcSpecification.viewType"])),
    }),
  ]),
  WarmThroughputSpecification: v.strictObject({
    readUnitsPerSecond: v.optional(whole(1)),
    writeUnitsPerSecond: v.optional(whole(1)),
  }),
};

const schemaDefinition = v.pipe(
  v.strictObject({
    /** Every column, with the ones that the other lists name. */
    allColumns: v.pipe(
      v.array(
        v.strictObject({
          name: keyspacesName,
          /** Such as `text`, or `frozen<address>` for a user-defined type. */
          type: v.pipe(v.string(), v.minLength(1)),
        }),
      ),
      v.minLength(1),
      v.check(
        (list) => new Set(list.map(nameOf)).size === list.length,
        "Expected each column once",
      ),
    ),
    /** Used only when Keyspaces creates the table. */
    partitionKeys: v.pipe(v.array(named), v.minLength(1)),
    /** Used only when Keyspaces creates the table. */
    clusteringKeys: v.optional(
      v.array(
        v.strictObject({
          name: keyspacesName,
          orderBy: v.picklist(
            values["schemaDefinition.clusteringKeys[].orderBy"],
          ),
        }),
      ),
    ),
    /** Used only when Keyspaces creates the table. */
    staticColumns: v.optional(v.array(named)),
  }),
  v.check(
    ({ allColumns, partitionKeys, clusteringKeys = [], staticColumns = [] }) =>
      [...partitionKeys, ...clusteringKeys, ...staticColumns].every((column) =>
        allColumns.some((other) => nameOf(other) === nameOf(column)),
      ),
    "Expected the columns of partitionKeys, clusteringKeys and staticColumns in allColumns too",
  ),
);

type Setting<Name extends keyof typeof settings> = v.InferOutput<
  (typeof settings)[Name]
>;

type Scaling = v.InferOutput<typeof scaling>;

export type KeyspacesTableKey = { KeyspaceName: string; TableName: string };

export type KeyspacesTableUpdateParams = {
  SchemaDefinition: v.InferOutput<typeof schemaDefinition>;
  CapacitySpecification?: Setting<"CapacitySpecification">;
  EncryptionSpecification?: Setting<"EncryptionSpecification">;
  PointInTimeRecovery?: Setting<"PointInTimeRecovery">;
  Ttl?: Setting<"Ttl">;
  DefaultTimeToLive?: number;
  ClientSideTimestamps?: Setting<"ClientSideTimestamps">;
  AutoScalingSpecification?: Setting<"AutoScalingSpecification">;
  ReplicaSpecifications?: Setting<"ReplicaSpecifications">;
  CdcSpecification?: Setting<"CdcSpecification">;
  WarmThroughputSpecification?: Setting<"WarmThroughputSpecification">;
  Tags?: Tags;
};

export type KeyspacesTableCreateParams = KeyspacesTableKey &
  KeyspacesTableUpdateParams & { Comment?: string };

export type KeyspacesTableSchema = {
  Key: KeyspacesTableKey;
  CreateParams: KeyspacesTableCreateParams;
  UpdateParams: KeyspacesTableUpdateParams;
  ReadResult: { ResourceArn: string; LatestStreamArn?: string };
};

const keyspacesTable = resource<KeyspacesTableSchema>({
  type: "aws/keyspaces/KeyspacesTable",
  provider: "@notation/aws/resources/keyspaces",
  deletes: "rows",
  untested: true,
  requireCreateResult: true,
  // The blueprint doesn't say how soon a read finds a new table.
  readLagsCreate: true,
  // The delete of a keyspace deletes its tables. Keyspaces refuses to delete a
  // type that a table uses.
  blocksDeleteOf: [KeyspacesKeyspace.type, KeyspacesUserDefinedType.type],
});

const optionalSetting = <Name extends keyof typeof settings>(name: Name) =>
  ({
    propertyType: "param",
    presence: "optional",
    value: settings[name],
  }) as const;

const keyspacesTableSchema = keyspacesTable.defineSchema({
  KeyspaceName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: keyspacesName,
  },
  TableName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: keyspacesName,
  },
  /** The columns and the keys. Deploy can only add a column. */
  SchemaDefinition: {
    propertyType: "param",
    presence: "required",
    value: schemaDefinition,
  },
  /** A description. Keyspaces can't change it. */
  Comment: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** Keyspaces bills each request by default, as `PAY_PER_REQUEST`. */
  CapacitySpecification: optionalSetting("CapacitySpecification"),
  /** Keyspaces uses a key of AWS by default. */
  EncryptionSpecification: optionalSetting("EncryptionSpecification"),
  /** Off by default. It lets you restore a table that was deleted. */
  PointInTimeRecovery: optionalSetting("PointInTimeRecovery"),
  /** Lets rows expire. It can't be turned off again. */
  Ttl: optionalSetting("Ttl"),
  /** After how many seconds a new row is deleted. 0 keeps rows forever. */
  DefaultTimeToLive: optionalSetting("DefaultTimeToLive"),
  /** Needed in several Regions. It can't be turned off again. */
  ClientSideTimestamps: optionalSetting("ClientSideTimestamps"),
  /** For a table with the capacity `PROVISIONED`. */
  AutoScalingSpecification: optionalSetting("AutoScalingSpecification"),
  /** The read capacity in single Regions, for a keyspace in several. */
  ReplicaSpecifications: optionalSetting("ReplicaSpecifications"),
  /** A stream with each change of a row, which keeps it for 24 hours. */
  CdcSpecification: optionalSetting("CdcSpecification"),
  /** The throughput that the table is ready for. Deploy only raises it. */
  WarmThroughputSpecification: optionalSetting("WarmThroughputSpecification"),
  /** Deploy removes a tag that isn't here. */
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.pipe(v.string(), v.minLength(1))),
    default: {},
  },
  ResourceArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  /** The newest stream of `CdcSpecification`. */
  LatestStreamArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

const OBSERVED = [
  "SchemaDefinition",
  "CapacitySpecification",
  "EncryptionSpecification",
  "PointInTimeRecovery",
  "Ttl",
  "DefaultTimeToLive",
  "ClientSideTimestamps",
  "AutoScalingSpecification",
  "ReplicaSpecifications",
  "CdcSpecification",
  "WarmThroughputSpecification",
] as const;

/**
 * Untested. Replacement is disabled. A table of Amazon Keyspaces. Create fails
 * when the table exists, and deploy doesn't take it over. Deploy never changes
 * or removes a column.
 *
 * Follows the blueprint `aws/keyspaces/table` at version 1.0.0.
 */
export const KeyspacesTable = keyspacesTableSchema.defineOperations({
  create: async (params) => {
    const mistake = wrongCapacity(params);
    if (mistake) {
      throw new Error(`Can't create the table ${params.TableName}. ${mistake}`);
    }
    await create(
      () => keyspacesClient().createTable(createRequest(params)),
      `The keyspace ${params.KeyspaceName} already has a table ${params.TableName}, or is changing. Notation can't confirm that this deployment created it. Choose another name. If an earlier deploy was interrupted and made this table, delete it and deploy again.`,
    );
  },

  // The read waits for a new table, and not the create, so that a deploy that
  // stops meanwhile has already recorded it. It leaves out the comment, which
  // can't change.
  read: async (key, context, params) => {
    const live = await readTable(key);
    checkTable(live, context);
    const ResourceArn = tagTarget(live.resourceArn, "resourceArn");
    return {
      ...key,
      ...observedParams(live, await readScaling(key, live, params), params),
      Tags: await liveTags(ResourceArn),
      ResourceArn,
      LatestStreamArn: live.latestStreamArn || undefined,
    } as KeyspacesTableCreateParams & KeyspacesTableSchema["ReadResult"];
  },

  update: async (key, patch, params, state, context) =>
    keepContext(context, async () => {
      const live = await readTable(key);
      checkTable(live, context);
      const made = (context?.made ?? []) as string[];
      if (made.length === 0) {
        const unsafe =
          wrongCapacity(params) ?? unsafeChange(live, patch, params, state);
        if (unsafe) {
          throw new Error(
            `Can't update the table ${key.KeyspaceName}.${key.TableName}. ${unsafe}`,
          );
        }
      }
      const scales = await readScaling(key, live, params);
      const next = updates(live, scales, patch, params).find(
        ([name]) => !made.includes(name),
      );
      if (next) {
        const [name, change] = next;
        if (
          live.status === "INACCESSIBLE_ENCRYPTION_CREDENTIALS" &&
          name !== "EncryptionSpecification"
        ) {
          throw new Error(
            `Keyspaces can't use the KMS key of the table ${key.KeyspaceName}.${key.TableName}. Give Keyspaces access to the key again, or change EncryptionSpecification.`,
          );
        }
        await calls.change(() =>
          keyspacesClient().updateTable({ ...tableKey(key), ...change }),
        );
        // Keyspaces makes one change at a time.
        throw waiting(
          `Keyspaces to update ${name} of the table ${key.KeyspaceName}.${key.TableName}`,
          context,
          { made: [...made, name] },
        );
      }
      if ("Tags" in patch) {
        await updateTags(
          tagTarget(live.resourceArn, "resourceArn"),
          params.Tags,
        );
      }
    }),

  delete: async (key, _state, context) =>
    keepContext(context, async () => {
      const live = await orMissing(readTable(key));
      if (!live) return;
      const name = `the table ${key.KeyspaceName}.${key.TableName}`;
      if (context?.deleting) {
        throw waiting(`Keyspaces to delete ${name}`, context);
      }
      // Keyspaces refuses to delete a table that is changing.
      checkState(
        name,
        live.status,
        { changing: CHANGING, failed: [] },
        context,
      );
      if (live.status !== "DELETING") {
        await calls.remove(
          () => keyspacesClient().deleteTable(tableKey(key)),
          "Wait until Keyspaces has finished other changes of the table, then try again.",
        );
      }
      throw waiting(`Keyspaces to delete ${name}`, context, { deleting: true });
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) return "Replacing this KeyspacesTable would delete its rows.";
    if (!desired) return undefined;
    return (
      changedSchema(previous, desired) ?? removedSetting(previous, desired)
    );
  },
});

export type KeyspacesTableInstance = InstanceType<typeof KeyspacesTable>;

type Params = KeyspacesTableUpdateParams;
type Live = Partial<GetTableOutput>;
type LiveScaling = Partial<GetTableAutoScalingSettingsOutput> | undefined;
type Context = ResourceOperationContext | undefined;
type Change = Omit<UpdateTableInput, "keyspaceName" | "tableName">;

const CHANGING = ["CREATING", "UPDATING", "RESTORING"];

const DEFAULT_VIEW = "NEW_AND_OLD_IMAGES";

/** CQL doesn't tell the case of a name apart, unless it is quoted. */
function nameOf({ name }: { name: string }): string {
  return name.toLowerCase();
}

const tableKey = ({ KeyspaceName, TableName }: KeyspacesTableKey) => ({
  keyspaceName: KeyspaceName,
  tableName: TableName,
});

async function readTable(key: KeyspacesTableKey): Promise<Live> {
  const live = await calls.read<Live>("KeyspacesTable", () =>
    keyspacesClient().getTable(tableKey(key)),
  );
  if (live.status === "DELETED") {
    throw new ResourceNotFoundError("KeyspacesTable was not found");
  }
  return live;
}

/** Waits while the table, its throughput or its stream changes. */
function checkTable(live: Live, context: Context): void {
  const table = `the table ${live.keyspaceName}.${live.tableName}`;
  const check = (name: string, state: string | undefined, ...busy: string[]) =>
    checkState(name, state, { changing: busy, failed: [] }, context);
  check(table, live.status, ...CHANGING, "DELETING");
  const warm = live.warmThroughputSpecification?.status;
  check(`the throughput of ${table}`, warm, "UPDATING");
  const stream = live.cdcSpecification?.status;
  check(`the stream of ${table}`, stream, "ENABLING", "DISABLING");
}

/** Reads the auto scaling if the table can have it and the config needs it. */
async function readScaling(
  key: KeyspacesTableKey,
  live: Live,
  params: Partial<Params> | undefined,
): Promise<LiveScaling> {
  const needed =
    live.capacitySpecification?.throughputMode === "PROVISIONED" &&
    (params?.CapacitySpecification ||
      params?.AutoScalingSpecification ||
      params?.ReplicaSpecifications);
  if (!needed) return undefined;
  return calls.read<Partial<GetTableAutoScalingSettingsOutput>>(
    "KeyspacesTable",
    () => keyspacesClient().getTableAutoScalingSettings(tableKey(key)),
  );
}

function createRequest(params: KeyspacesTableCreateParams): CreateTableInput {
  return {
    ...tableKey(params),
    schemaDefinition: params.SchemaDefinition,
    comment:
      params.Comment === undefined ? undefined : { message: params.Comment },
    capacitySpecification: params.CapacitySpecification,
    encryptionSpecification: params.EncryptionSpecification,
    pointInTimeRecovery: params.PointInTimeRecovery,
    ttl: params.Ttl,
    defaultTimeToLive: params.DefaultTimeToLive,
    clientSideTimestamps: params.ClientSideTimestamps,
    autoScalingSpecification: params.AutoScalingSpecification,
    replicaSpecifications: params.ReplicaSpecifications,
    cdcSpecification: params.CdcSpecification,
    warmThroughputSpecification: params.WarmThroughputSpecification,
    tags: keyspacesTags(params.Tags),
  };
}

/** Why the settings of the capacity don't fit together. */
function wrongCapacity(params: Params): string | undefined {
  if (params.CapacitySpecification?.throughputMode === "PROVISIONED") {
    return undefined;
  }
  const extra = [
    params.AutoScalingSpecification && "AutoScalingSpecification",
    params.ReplicaSpecifications && "ReplicaSpecifications",
  ].filter(Boolean);
  return extra.length > 0
    ? `${extra.join(" and ")} needs a CapacitySpecification with the throughputMode PROVISIONED.`
    : undefined;
}

const isOn = (scale: { autoScalingDisabled?: boolean } | undefined) =>
  scale !== undefined && scale.autoScalingDisabled !== true;

/** What a table has for a dimension that was never scaled. */
const OFF = { autoScalingDisabled: true };

/**
 * Returns the live settings by the names of the params. Auto scaling changes
 * the capacity by itself, so a capacity that it controls has the value of the
 * config.
 */
function settingsOf(
  live: Live,
  scales: LiveScaling,
  params: Partial<Params> | undefined,
): Partial<Params> {
  const capacity = live.capacitySpecification;
  const wanted = params?.CapacitySpecification;
  const units = wanted?.throughputMode === "PROVISIONED" ? wanted : undefined;
  const auto = scales?.autoScalingSpecification;
  const warm = live.warmThroughputSpecification;
  const wantedWarm = params?.WarmThroughputSpecification;
  // Keyspaces raises the warm throughput by itself, and never lowers it.
  const atLeast = (now: number | undefined, min: number | undefined) =>
    min !== undefined && now !== undefined && now >= min ? min : now;
  return {
    SchemaDefinition: params?.SchemaDefinition && {
      ...params.SchemaDefinition,
      allColumns: params.SchemaDefinition.allColumns.filter((column) =>
        hasColumn(live, column),
      ),
    },
    CapacitySpecification:
      capacity?.throughputMode === "PROVISIONED"
        ? {
            throughputMode: "PROVISIONED",
            readCapacityUnits:
              isOn(auto?.readCapacityAutoScaling) && units
                ? units.readCapacityUnits
                : capacity.readCapacityUnits,
            writeCapacityUnits:
              isOn(auto?.writeCapacityAutoScaling) && units
                ? units.writeCapacityUnits
                : capacity.writeCapacityUnits,
          }
        : { throughputMode: "PAY_PER_REQUEST" },
    EncryptionSpecification: live.encryptionSpecification ?? {
      type: "AWS_OWNED_KMS_KEY",
    },
    PointInTimeRecovery: live.pointInTimeRecovery ?? { status: "DISABLED" },
    Ttl: live.ttl,
    DefaultTimeToLive: live.defaultTimeToLive ?? 0,
    ClientSideTimestamps: live.clientSideTimestamps,
    AutoScalingSpecification: {
      readCapacityAutoScaling: auto?.readCapacityAutoScaling ?? OFF,
      writeCapacityAutoScaling: auto?.writeCapacityAutoScaling ?? OFF,
    },
    ReplicaSpecifications: params?.ReplicaSpecifications?.flatMap((entry) => {
      const inRegion = ({ region }: { region?: string }) =>
        region === entry.region;
      const replica = live.replicaSpecifications?.find(inRegion);
      if (!replica) return [];
      const scale =
        scales?.replicaSpecifications?.find(inRegion)?.autoScalingSpecification
          ?.readCapacityAutoScaling;
      return [
        {
          region: entry.region,
          readCapacityUnits:
            isOn(scale) && entry.readCapacityUnits !== undefined
              ? entry.readCapacityUnits
              : replica.capacitySpecification?.readCapacityUnits,
          readCapacityAutoScaling: scale ?? OFF,
        },
      ];
    }),
    CdcSpecification:
      live.cdcSpecification?.status === "ENABLED"
        ? { status: "ENABLED", viewType: live.cdcSpecification.viewType }
        : { status: "DISABLED" },
    WarmThroughputSpecification: {
      readUnitsPerSecond: atLeast(
        warm?.readUnitsPerSecond,
        wantedWarm?.readUnitsPerSecond,
      ),
      writeUnitsPerSecond: atLeast(
        warm?.writeUnitsPerSecond,
        wantedWarm?.writeUnitsPerSecond,
      ),
    },
  } as Partial<Params>;
}

const observedParams = (
  live: Live,
  scales: LiveScaling,
  params: Partial<Params> | undefined,
) =>
  observedSettings<Partial<Params>>(
    OBSERVED,
    settingsOf(live, scales, params),
    params,
  );

const hasColumn = (live: Live, column: { name: string }) =>
  (live.schemaDefinition?.allColumns ?? []).some(
    (other) => nameOf(other) === nameOf(column),
  );

/**
 * Returns the updates that the table still needs, in order. A call can change
 * only one setting, except that it takes all settings of the capacity.
 */
function updates(
  live: Live,
  scales: LiveScaling,
  patch: object,
  params: Params,
): [string, Change][] {
  const current = settingsOf(live, scales, params);
  const observed = observedParams(live, scales, params);
  const changes = (name: (typeof OBSERVED)[number]) =>
    name in patch &&
    params[name] !== undefined &&
    params[name] !== null &&
    !sameValue(params[name], observed[name]);

  const list: [string, Change][] = [];
  const add = (
    name: (typeof OBSERVED)[number],
    change: (wanted: never) => Change,
  ) => {
    if (changes(name)) list.push([name, change(params[name] as never)]);
  };
  // First, because Keyspaces can't change a table whose key it can't use.
  add("EncryptionSpecification", (encryptionSpecification) => ({
    encryptionSpecification,
  }));
  add("PointInTimeRecovery", (pointInTimeRecovery) => ({
    pointInTimeRecovery,
  }));
  add("SchemaDefinition", ({ allColumns }: Params["SchemaDefinition"]) => ({
    addColumns: allColumns.filter((column) => !hasColumn(live, column)),
  }));
  add("ClientSideTimestamps", (clientSideTimestamps) => ({
    clientSideTimestamps,
  }));
  add("Ttl", (ttl) => ({ ttl }));
  add("DefaultTimeToLive", (defaultTimeToLive) => ({ defaultTimeToLive }));

  const capacity: Change = {};
  if (changes("CapacitySpecification")) {
    capacity.capacitySpecification = params.CapacitySpecification;
    const now = live.capacitySpecification;
    const auto = scales?.autoScalingSpecification;
    const sent = params.CapacitySpecification;
    // A call needs both units. Auto scaling keeps the one that it controls.
    if (
      sent?.throughputMode === "PROVISIONED" &&
      now?.throughputMode === "PROVISIONED"
    ) {
      capacity.capacitySpecification = {
        ...sent,
        readCapacityUnits:
          (isOn(auto?.readCapacityAutoScaling) && now.readCapacityUnits) ||
          sent.readCapacityUnits,
        writeCapacityUnits:
          (isOn(auto?.writeCapacityAutoScaling) && now.writeCapacityUnits) ||
          sent.writeCapacityUnits,
      };
    }
  }
  if (changes("AutoScalingSpecification")) {
    const live = current.AutoScalingSpecification;
    const wanted = params.AutoScalingSpecification;
    capacity.autoScalingSpecification = {
      readCapacityAutoScaling: withLivePolicy(
        wanted?.readCapacityAutoScaling,
        live?.readCapacityAutoScaling,
      ),
      writeCapacityAutoScaling: withLivePolicy(
        wanted?.writeCapacityAutoScaling,
        live?.writeCapacityAutoScaling,
      ),
    };
  }
  if (changes("ReplicaSpecifications")) {
    capacity.replicaSpecifications = params.ReplicaSpecifications?.map(
      (entry) => ({
        ...entry,
        readCapacityAutoScaling: withLivePolicy(
          entry.readCapacityAutoScaling,
          current.ReplicaSpecifications?.find(
            ({ region }) => region === entry.region,
          )?.readCapacityAutoScaling,
        ),
      }),
    );
  }
  if (Object.keys(capacity).length > 0) list.push(["the capacity", capacity]);

  add("WarmThroughputSpecification", (warmThroughputSpecification) => ({
    warmThroughputSpecification,
  }));
  add("CdcSpecification", (cdcSpecification) => ({ cdcSpecification }));
  return list;
}

/** Adds the live members of a policy that the config leaves out. */
function withLivePolicy(
  scale: Scaling | undefined,
  live: Scaling | undefined,
): Scaling | undefined {
  if (!scale || scale.autoScalingDisabled) return scale;
  return settingsToSend<{ scale?: Scaling }>(
    ["scale"],
    { scale: live },
    {},
    { scale },
  ).scale;
}

/** Why deploy doesn't make a change. This compares with the live table. */
function unsafeChange(
  live: Live,
  patch: object,
  params: Params,
  recorded: Partial<Params>,
): string | undefined {
  const columns = params.SchemaDefinition.allColumns;
  const removed = (recorded.SchemaDefinition?.allColumns ?? []).filter(
    (column) =>
      hasColumn(live, column) &&
      !columns.some((other) => nameOf(other) === nameOf(column)),
  );
  if ("SchemaDefinition" in patch && removed.length > 0) {
    return `Deploy doesn't remove a column, because that deletes its data. Put ${removed.map(({ name }) => name).join(", ")} back in allColumns, or drop it with CQL first.`;
  }
  const stream = live.cdcSpecification;
  const wanted = params.CdcSpecification;
  if (
    "CdcSpecification" in patch &&
    stream?.status === "ENABLED" &&
    wanted?.status === "ENABLED" &&
    (wanted.viewType ?? DEFAULT_VIEW) !== (stream.viewType ?? DEFAULT_VIEW)
  ) {
    return OTHER_VIEW;
  }
  return undefined;
}

const OTHER_VIEW =
  "Keyspaces can't change the viewType of a stream. Set the status of CdcSpecification to DISABLED and deploy, then enable a new stream with the other viewType.";

/** Why a change of the schema or the stream isn't possible. */
function changedSchema(
  previous: Partial<Params>,
  desired: Params,
): string | undefined {
  const before = previous.SchemaDefinition;
  const after = desired.SchemaDefinition;
  const known = (...list: unknown[]) =>
    list.every((value) => !containsUnknownAfterApply(value));
  if (before && known(before, after)) {
    const lists = ["partitionKeys", "clusteringKeys", "staticColumns"] as const;
    for (const name of lists) {
      if (sameValue(before[name] ?? [], after[name] ?? [])) continue;
      return `Keyspaces uses ${name} only when it creates the table. Set it back, or declare another table with its own ID and name.`;
    }
    const typeOf = (text: string) => text.toLowerCase().replaceAll(/\s/g, "");
    for (const column of after.allColumns) {
      const old = before.allColumns.find(
        (other) => nameOf(other) === nameOf(column),
      );
      if (!old || typeOf(old.type) === typeOf(column.type)) continue;
      return `Keyspaces can't change the type of the column ${column.name} from ${old.type} to ${column.type}. Set it back, or add a column with another name.`;
    }
  }
  const stream = previous.CdcSpecification;
  const wanted = desired.CdcSpecification;
  if (
    known(stream, wanted) &&
    stream?.status === "ENABLED" &&
    wanted?.status === "ENABLED" &&
    (stream.viewType ?? DEFAULT_VIEW) !== (wanted.viewType ?? DEFAULT_VIEW)
  ) {
    return OTHER_VIEW;
  }
  return undefined;
}

/** Names a setting that the config leaves out, and that Keyspaces keeps. */
function removedSetting(
  previous: Partial<Params>,
  desired: Params,
): string | undefined {
  const mode = desired.CapacitySpecification;
  const perRequest =
    !isUnknownAfterApply(mode) && mode?.throughputMode === "PAY_PER_REQUEST";
  const names = [
    "PointInTimeRecovery",
    "DefaultTimeToLive",
    "EncryptionSpecification",
    "CapacitySpecification",
    "CdcSpecification",
    // A table that is billed for each request has no auto scaling.
    ...(perRequest
      ? []
      : (["AutoScalingSpecification", "ReplicaSpecifications"] as const)),
  ] as const;
  for (const name of names) {
    const before = previous[name];
    const after = desired[name];
    if (before === undefined || containsUnknownAfterApply(after)) continue;
    // The other forms of a setting have other members, such as the ARN of a key.
    const removed =
      after === undefined
        ? name
        : name === "AutoScalingSpecification"
          ? removedMember(before, whenOff(after, before), name)
          : name === "ReplicaSpecifications"
            ? removedReplica(before, after)
            : undefined;
    if (removed) {
      return `Keyspaces keeps ${removed} when your code leaves it out. Set ${removed} to the value that you want instead of removing it.`;
    }
  }
  return undefined;
}

/** Adds the members that a config can leave out when it turns scaling off. */
const whenOff = (after: unknown, before: unknown): unknown => {
  if (!isPlainObject(after) || !isPlainObject(before)) return after;
  if (after.autoScalingDisabled === true) return before;
  return Object.fromEntries(
    Object.entries(after).map(([name, value]) => [
      name,
      whenOff(value, before[name]),
    ]),
  );
};

function removedReplica(before: unknown, after: unknown): string | undefined {
  if (!Array.isArray(before) || !Array.isArray(after)) return undefined;
  const byRegion = (list: Setting<"ReplicaSpecifications">) =>
    Object.fromEntries(list.map((entry) => [entry.region, entry]));
  const wanted = byRegion(after);
  return removedMember(
    byRegion(before),
    whenOff(wanted, byRegion(before)),
    "ReplicaSpecifications",
  );
}
