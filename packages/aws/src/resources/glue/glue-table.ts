// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  sameValue,
} from "@notation/resource";
import type {
  CreateTableInput,
  GetTableOutput,
  UpdateTableInput,
} from "@notation/blueprints-aws-glue";
import { orMissing, readOrMissing, remove } from "src/resources/utils/calls";
import { mapToStandardError } from "src/resources/utils/errors";
import { withLiveMembers } from "src/resources/utils/live-members";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { hideSentBack } from "src/resources/utils/sent-back";
import { glueClient } from "./client";
import { GlueDatabase } from "./glue-database";
import {
  accountCatalogId,
  createNew,
  lowercaseName,
  observed,
  plainMap,
  plainText,
  textsOfOthers,
} from "./shared";

const text = v.pipe(v.string(), v.minLength(1));
const whole = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

const columns = v.array(
  v.strictObject({
    Name: v.pipe(text, v.maxLength(255)),
    /** Such as `string`, `bigint` or `array<string>`. */
    Type: v.optional(v.string()),
    Comment: v.optional(v.pipe(v.string(), v.maxLength(255))),
    Parameters: v.optional(plainMap),
  }),
);

const storageDescriptor = v.strictObject({
  /** The columns, without the partition keys. */
  Columns: v.optional(columns),
  /** The folder of the data, such as `s3://shop-lake/orders/`. */
  Location: v.optional(plainText),
  AdditionalLocations: v.optional(v.array(plainText)),
  InputFormat: v.optional(v.string()),
  OutputFormat: v.optional(v.string()),
  Compressed: v.optional(v.boolean()),
  NumberOfBuckets: v.optional(v.pipe(v.number(), v.integer())),
  SerdeInfo: v.optional(
    v.strictObject({
      Name: v.optional(text),
      SerializationLibrary: v.optional(text),
      Parameters: v.optional(plainMap),
    }),
  ),
  BucketColumns: v.optional(v.array(text)),
  SortColumns: v.optional(
    v.array(
      v.strictObject({
        Column: text,
        /** 1 for ascending, 0 for descending. */
        SortOrder: whole(0, 1),
      }),
    ),
  ),
  Parameters: v.optional(plainMap),
  SkewedInfo: v.optional(
    v.strictObject({
      SkewedColumnNames: v.optional(v.array(text)),
      SkewedColumnValues: v.optional(v.array(v.string())),
      SkewedColumnValueLocationMaps: v.optional(plainMap),
    }),
  ),
  StoredAsSubDirectories: v.optional(v.boolean()),
  /** A schema in the Glue Schema Registry, in place of `Columns`. */
  SchemaReference: v.optional(
    v.strictObject({
      SchemaId: v.optional(
        v.strictObject({
          SchemaArn: v.optional(text),
          SchemaName: v.optional(text),
          RegistryName: v.optional(text),
        }),
      ),
      SchemaVersionId: v.optional(text),
      SchemaVersionNumber: v.optional(whole(1, 100_000)),
    }),
  ),
});

const targetTable = v.strictObject({
  CatalogId: accountCatalogId,
  DatabaseName: lowercaseName,
  Name: lowercaseName,
  Region: v.optional(text),
});

const openTableFormatInput = v.strictObject({
  IcebergInput: v.strictObject({
    MetadataOperation: v.literal("CREATE"),
    /** The version of the Iceberg format, such as `2`. */
    Version: v.optional(text),
  }),
});

export type GlueTableKey = {
  CatalogId: string;
  DatabaseName: string;
  Name: string;
};

export type GlueTableUpdateParams = {
  Description?: string;
  Owner?: string;
  Retention?: number;
  StorageDescriptor?: v.InferOutput<typeof storageDescriptor>;
  PartitionKeys?: v.InferOutput<typeof columns>;
  TableType?: string;
  Parameters?: Record<string, string>;
  ViewOriginalText?: string;
  ViewExpandedText?: string;
  TargetTable?: v.InferOutput<typeof targetTable>;
};

export type GlueTableSchema = {
  Key: GlueTableKey;
  CreateParams: GlueTableKey &
    GlueTableUpdateParams & {
      OpenTableFormatInput?: v.InferOutput<typeof openTableFormatInput>;
    };
  UpdateParams: GlueTableUpdateParams;
  ReadResult: {};
};

const glueTable = resource<GlueTableSchema>({
  type: "aws/glue/GlueTable",
  provider: "@notation/aws/resources/glue",
  deletes: "the table's definition, its partitions and its old versions",
  requireCreateResult: true,
  untested: true,
  // DeleteDatabase also deletes the tables in the database.
  blocksDeleteOf: [GlueDatabase.type],
});

const key = {
  propertyType: "param",
  presence: "required",
  immutable: true,
} as const;
const optional = { propertyType: "param", presence: "optional" } as const;

const glueTableSchema = glueTable.defineSchema({
  /** The ID of the account that has the Data Catalog. */
  CatalogId: { ...key, secondaryKey: true, value: accountCatalogId },
  DatabaseName: { ...key, secondaryKey: true, value: lowercaseName },
  Name: { ...key, primaryKey: true, value: lowercaseName },
  Description: { ...optional, value: v.pipe(v.string(), v.maxLength(2048)) },
  Owner: { ...optional, value: v.pipe(text, v.maxLength(255)) },
  Retention: { ...optional, value: whole(0) },
  /** The columns, and where and how the data is stored. */
  StorageDescriptor: { ...optional, value: storageDescriptor },
  /** The columns that divide the data into partitions, in their order. */
  PartitionKeys: { ...optional, value: columns },
  /** Such as `EXTERNAL_TABLE` or `VIRTUAL_VIEW`. */
  TableType: { ...optional, value: v.pipe(v.string(), v.maxLength(255)) },
  /** Such as `{ classification: "parquet" }`. */
  Parameters: { ...optional, value: plainMap },
  /** The query of a view. */
  ViewOriginalText: { ...optional, value: v.string() },
  ViewExpandedText: { ...optional, value: v.string() },
  /** The table that a resource link stands for. */
  TargetTable: { ...optional, value: targetTable },
  /** Makes Glue write the first metadata file of an Iceberg table. */
  OpenTableFormatInput: {
    ...optional,
    immutable: true,
    value: openTableFormatInput,
    rejectReplace: () =>
      "Glue uses OpenTableFormatInput only when it creates a table. Set it back, or declare another table with its own ID and name.",
  },
} as const);

const SETTINGS = [
  "Description",
  "Owner",
  "Retention",
  "StorageDescriptor",
  "PartitionKeys",
  "TableType",
  "Parameters",
  "ViewOriginalText",
  "ViewExpandedText",
  "TargetTable",
] as const satisfies readonly (keyof GlueTableUpdateParams)[];

/**
 * Each commit to an Iceberg table moves these parameters to a new metadata
 * file. An older value would undo the commits after it.
 */
const ICEBERG_STATE = [
  "metadata_location",
  "previous_metadata_location",
] as const;

type LiveTable = NonNullable<GetTableOutput["Table"]>;

const readTable = async ({
  CatalogId,
  DatabaseName,
  Name,
}: GlueTableKey): Promise<LiveTable> =>
  (
    await readOrMissing("GlueTable", () =>
      glueClient().getTable({ CatalogId, DatabaseName, Name }),
    )
  ).Table;

const nameOf = ({ DatabaseName, Name }: GlueTableKey) =>
  `the table ${DatabaseName}.${Name}`;

const glueTableOperations = glueTableSchema.defineOperations({
  create: async (params) => {
    const { CatalogId, DatabaseName, Name, OpenTableFormatInput } = params;
    await createNew(
      nameOf(params),
      () => readTable(params),
      () =>
        glueClient().createTable({
          CatalogId,
          DatabaseName,
          TableInput: {
            Name,
            ...Object.fromEntries(SETTINGS.map((name) => [name, params[name]])),
          },
          OpenTableFormatInput,
        } as CreateTableInput),
    );
  },

  // OpenTableFormatInput is left out, because Glue doesn't return it.
  read: async (key, _context, params) => {
    const live = await readTable(key);
    return {
      CatalogId: key.CatalogId,
      DatabaseName: key.DatabaseName,
      Name: key.Name,
      ...observed<GlueTableUpdateParams>(
        SETTINGS,
        { ...live, Parameters: withIcebergState(live, params) },
        params,
      ),
    };
  },

  update: async (key, _patch, params, state) => {
    const { CatalogId, DatabaseName, Name } = key;
    const live = await readTable(key);
    const problem = refusedUpdate(live, params);
    if (problem) throw new Error(`Can't update ${nameOf(key)}. ${problem}`);
    const TableInput = tableInput(Name, live, state, params);
    try {
      await glueClient().updateTable({
        CatalogId,
        DatabaseName,
        TableInput,
        // Glue refuses the update if the table has changed since the read.
        // Otherwise it could undo the commit of a query engine.
        VersionId: live.VersionId,
      } as UpdateTableInput);
    } catch (error) {
      // A version such as 1 isn't a secret, and can be any number in the text.
      const { VersionId: _version, ...rest } = live;
      throw hideSentBack(
        mapToStandardError(error),
        textsOfOthers(rest, { ...key, ...params }),
      );
    }
  },

  delete: async (key) => {
    const live = await orMissing(readTable(key));
    if (!live) return;
    if (live.FederatedTable || live.IsMaterializedView) {
      throw new ResourceDeletionRefusedError(
        `${nameOf(key)} is now ${live.FederatedTable ? "a federated table" : "a materialized view"}, so a delete could also remove its data. Delete it yourself if you don't need the data.`,
      );
    }
    const { CatalogId, DatabaseName, Name } = key;
    await remove(() =>
      glueClient().deleteTable({ CatalogId, DatabaseName, Name }),
    );
  },

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this GlueTable would delete its partitions and old versions. Declare another table with its own ID and name.";
    }
    if (!desired || isUnknownAfterApply(desired)) return undefined;
    if (previous.StorageDescriptor && !desired.StorageDescriptor) {
      return "Queries couldn't read the table without StorageDescriptor. Set it back.";
    }
    if (!previous.TargetTable !== !desired.TargetTable) {
      return "A table can't become a resource link, or the other way round. Declare another table with its own ID and name.";
    }
    for (const name of ICEBERG_STATE) {
      const before = previous.Parameters?.[name];
      const after = desired.Parameters?.[name];
      if (before && after && !isUnknownAfterApply(after) && before !== after) {
        return `Another ${name} would undo the commits to the Iceberg table. Set it back. Deploy only uses it to create the table.`;
      }
    }
    return samePartitionKeys(previous.PartitionKeys, desired.PartitionKeys)
      ? undefined
      : PARTITION_KEYS;
  },
});

/**
 * Untested. Replacement is disabled. The definition of a table or a view in the
 * Glue Data Catalog. The data itself is in a store such as S3, and stays there
 * when the table is deleted. Create fails when the database has a table with the
 * name, and deploy doesn't take it over. Delete succeeds when the table is
 * already gone.
 *
 * Follows the blueprint `aws/glue/table` at version 1.0.0.
 */
export const GlueTable = refuseCredentials(glueTableOperations, {
  reason:
    "Notation would store it in its state. Keep it in AWS Secrets Manager.",
});

export type GlueTableInstance = InstanceType<typeof GlueTable>;

const PARTITION_KEYS =
  "The partitions of the table have a value for each of its PartitionKeys, and would no longer match other keys. Keep the names and the order of PartitionKeys, or declare another table with its own ID and name.";

const samePartitionKeys = (
  a: GlueTableUpdateParams["PartitionKeys"],
  b: GlueTableUpdateParams["PartitionKeys"],
): boolean => {
  if (isUnknownAfterApply(a) || isUnknownAfterApply(b)) return true;
  const names = (keys: typeof a) => (keys ?? []).map(({ Name }) => Name);
  const [from, to] = [names(a), names(b)];
  if ([...from, ...to].some((name) => isUnknownAfterApply(name))) return true;
  return sameValue(from, to);
};

const isIceberg = (live: LiveTable): boolean =>
  /^iceberg$/i.test(live.Parameters?.table_type ?? "") ||
  live.Parameters?.metadata_location !== undefined;

/**
 * Returns the live parameters for a comparison with config. Config can have the
 * metadata file that the Iceberg table had at first, which isn't a change.
 */
function withIcebergState(
  live: LiveTable,
  params: GlueTableUpdateParams | undefined,
): Record<string, string> | undefined {
  const parameters = { ...live.Parameters };
  for (const name of ICEBERG_STATE) {
    const first = params?.Parameters?.[name];
    if (parameters[name] !== undefined && first) parameters[name] = first;
  }
  return live.Parameters && parameters;
}

/** Why deploy can't change the live table without a loss. */
function refusedUpdate(
  live: LiveTable,
  params: GlueTableUpdateParams,
): string | undefined {
  if (live.FederatedTable || live.ViewDefinition || live.IsMaterializedView) {
    return "Someone made it a federated table or a view with a ViewDefinition, which Notation doesn't manage.";
  }
  if (!live.VersionId) {
    return "Glue returned no VersionId, so the update could undo a change that someone else makes at the same time.";
  }
  if (
    params.PartitionKeys &&
    !samePartitionKeys(live.PartitionKeys, params.PartitionKeys)
  ) {
    return `In Glue, its partition keys are ${JSON.stringify((live.PartitionKeys ?? []).map(({ Name }) => Name))}. ${PARTITION_KEYS}`;
  }
  if (!isIceberg(live)) return undefined;
  const { StorageDescriptor, PartitionKeys } = params;
  const wanted = {
    ...(StorageDescriptor && { StorageDescriptor }),
    ...(PartitionKeys && { PartitionKeys }),
  };
  return sameValue(
    observed<GlueTableUpdateParams>(
      ["StorageDescriptor", "PartitionKeys"],
      live,
      wanted,
    ),
    wanted,
  )
    ? undefined
    : "It is an Iceberg table, whose columns and location are also in its metadata file, and deploy can't change them there. Change the table with a query, such as ALTER TABLE in Athena, make StorageDescriptor in your code the same, then deploy again.";
}

/**
 * These only make sense as a whole. When config drops one, an update can't keep
 * the members that someone else added.
 */
const WHOLE = ["SchemaReference", "SkewedInfo"] as const;

/**
 * Returns the whole table, because an update removes what it leaves out.
 * Settings that config never had keep their live values.
 */
function tableInput(
  Name: string,
  live: LiveTable,
  previous: Partial<GlueTableUpdateParams>,
  params: GlueTableUpdateParams,
): UpdateTableInput["TableInput"] {
  const input: Record<string, unknown> = {
    Name,
    LastAccessTime: live.LastAccessTime,
    LastAnalyzedTime: live.LastAnalyzedTime,
  };
  for (const name of SETTINGS) {
    input[name] = withLiveMembers<unknown>(
      live[name],
      previous[name],
      params[name],
    );
  }
  const storage = input.StorageDescriptor as
    Record<string, unknown> | undefined;
  for (const name of WHOLE) {
    if (
      previous.StorageDescriptor?.[name] &&
      !params.StorageDescriptor?.[name]
    ) {
      delete storage?.[name];
    }
  }
  if (isIceberg(live)) {
    input.StorageDescriptor = live.StorageDescriptor;
    input.PartitionKeys = live.PartitionKeys;
    const parameters = { ...(input.Parameters as Record<string, string>) };
    for (const name of ["table_type", ...ICEBERG_STATE]) {
      const value = live.Parameters?.[name];
      if (value !== undefined) parameters[name] = value;
    }
    input.Parameters = parameters;
  } else if (params.StorageDescriptor?.SchemaReference) {
    const { Columns, ...rest } = storage ?? {};
    // Glue returns the columns of the schema, which aren't part of config.
    input.StorageDescriptor = {
      ...rest,
      ...(params.StorageDescriptor.Columns && { Columns }),
      SchemaReference: params.StorageDescriptor.SchemaReference,
    };
  }
  return input as UpdateTableInput["TableInput"];
}
