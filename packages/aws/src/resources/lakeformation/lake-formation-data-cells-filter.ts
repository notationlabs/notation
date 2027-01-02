// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetDataCellsFilterOutput } from "@notation/blueprints-aws-lakeformation";
import { change, readOrMissing, remove } from "src/resources/utils/calls";
import { callsByCode } from "src/resources/utils/calls-by-code";
import { exactlyOne } from "src/resources/utils/exactly-one";
import { lakeFormationClient } from "./client";
import {
  catalogId,
  columnNames,
  entityName,
  glueName,
  sameSet,
} from "./shared";

export type LakeFormationDataCellsFilterKey = {
  TableCatalogId: string;
  DatabaseName: string;
  TableName: string;
  Name: string;
};

type RowFilter = {
  FilterExpression?: string;
  AllRowsWildcard?: Record<string, never>;
};

type ColumnWildcard = { ExcludedColumnNames?: string[] };

export type LakeFormationDataCellsFilterUpdateParams = {
  RowFilter: RowFilter;
  ColumnNames?: string[];
  ColumnWildcard?: ColumnWildcard;
};

export type LakeFormationDataCellsFilterCreateParams =
  LakeFormationDataCellsFilterKey & LakeFormationDataCellsFilterUpdateParams;

export type LakeFormationDataCellsFilterSchema = {
  Key: LakeFormationDataCellsFilterKey;
  CreateParams: LakeFormationDataCellsFilterCreateParams;
  UpdateParams: LakeFormationDataCellsFilterUpdateParams;
  ReadResult: {};
};

const lakeFormationDataCellsFilter =
  resource<LakeFormationDataCellsFilterSchema>({
    type: "aws/lakeformation/LakeFormationDataCellsFilter",
    provider: "@notation/aws/resources/lakeformation",
    deletes: "access that was granted through the filter",
    untested: true,
    requireCreateResult: true,
    // The blueprint doesn't say how soon a read finds a new filter.
    readLagsCreate: true,
  });

const keyPart = <const Value>(value: Value) =>
  ({
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value,
  }) as const;

const lakeFormationDataCellsFilterSchema =
  lakeFormationDataCellsFilter.defineSchema({
    /** The catalog of the table, which is usually the ID of the account. */
    TableCatalogId: keyPart(catalogId),
    /** In lowercase, as Glue stores it. */
    DatabaseName: keyPart(glueName),
    /** In lowercase, as Glue stores it. */
    TableName: keyPart(glueName),
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: entityName,
    },
    /**
     * The rows that a principal can read: a PartiQL predicate in
     * `FilterExpression`, or `AllRowsWildcard: {}` for all rows.
     */
    RowFilter: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.strictObject({
          FilterExpression: v.optional(
            v.pipe(v.string(), v.minLength(1), v.maxLength(2048)),
          ),
          AllRowsWildcard: v.optional(v.strictObject({})),
        }),
        exactlyOne<RowFilter>("FilterExpression", "AllRowsWildcard"),
      ) as v.GenericSchema<RowFilter>,
    },
    /** The columns that a principal can read. Leave out `ColumnWildcard`. */
    ColumnNames: {
      propertyType: "param",
      presence: "optional",
      value: columnNames,
    },
    /**
     * All columns, except those in `ExcludedColumnNames`. Leave out
     * `ColumnNames`.
     */
    ColumnWildcard: {
      propertyType: "param",
      presence: "optional",
      value: v.strictObject({
        ExcludedColumnNames: v.optional(columnNames),
      }),
    },
  } as const);

/**
 * Untested. Replacement is disabled. The rows and columns of a table that a
 * principal can read with a `SELECT` permission on the filter. Create fails
 * when the filter exists, and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/lakeformation/data-cells-filter` at version 1.0.0.
 */
export const LakeFormationDataCellsFilter =
  lakeFormationDataCellsFilterSchema.defineOperations({
    create: async (params) => {
      checkColumns(params);
      await create(
        () =>
          lakeFormationClient().createDataCellsFilter({
            TableData: tableData(params, params),
          }),
        `The table ${params.DatabaseName}.${params.TableName} already has a data cells filter ${params.Name}, and Notation can't confirm that this deployment created it. Choose another name. If an earlier deploy was interrupted and made this filter, delete it and deploy again.`,
      );
    },

    read: async (key, _context, params) => {
      const { DataCellsFilter: live } = await readOrMissing(
        "LakeFormationDataCellsFilter",
        () => lakeFormationClient().getDataCellsFilter(key),
      );
      return { ...key, ...observed(live, params) };
    },

    // An update replaces the whole filter. The config always has all of it,
    // except for the ID of the version, which Lake Formation sets.
    update: async (key, _patch, params) => {
      checkColumns(params);
      await change(() =>
        lakeFormationClient().updateDataCellsFilter({
          TableData: tableData(key, params),
        }),
      );
    },

    delete: async (key) => {
      await remove(() => lakeFormationClient().deleteDataCellsFilter(key));
    },
  });

export type LakeFormationDataCellsFilterInstance = InstanceType<
  typeof LakeFormationDataCellsFilter
>;

const { create } = callsByCode({});

function checkColumns({
  ColumnNames,
  ColumnWildcard,
}: LakeFormationDataCellsFilterUpdateParams): void {
  if ((ColumnNames === undefined) === (ColumnWildcard === undefined)) {
    throw new Error(
      "Set either ColumnNames or ColumnWildcard. Use ColumnWildcard: {} for all columns.",
    );
  }
}

const tableData = (
  key: LakeFormationDataCellsFilterKey,
  params: LakeFormationDataCellsFilterUpdateParams,
) => ({
  TableCatalogId: key.TableCatalogId,
  DatabaseName: key.DatabaseName,
  TableName: key.TableName,
  Name: key.Name,
  RowFilter: params.RowFilter,
  ColumnNames: params.ColumnNames,
  ColumnWildcard: params.ColumnWildcard,
});

/**
 * Returns the live filter in the form of the config. A kind of columns that the
 * config has and the filter doesn't is null, so that deploy restores it.
 */
function observed(
  live: GetDataCellsFilterOutput["DataCellsFilter"],
  params: LakeFormationDataCellsFilterUpdateParams | undefined,
) {
  const columns = live.ColumnNames ?? [];
  const wildcard = live.ColumnWildcard;
  const inOrder = (wanted: string[] | undefined, found: string[]) =>
    wanted && sameSet(wanted, found) ? wanted : found;
  const result: {
    RowFilter: RowFilter;
    ColumnNames?: string[] | null;
    ColumnWildcard?: ColumnWildcard | null;
  } = {
    RowFilter: live.RowFilter?.AllRowsWildcard
      ? { AllRowsWildcard: {} }
      : { FilterExpression: live.RowFilter?.FilterExpression ?? "" },
  };
  if (!params || params.ColumnNames) {
    result.ColumnNames =
      columns.length > 0 && !wildcard
        ? inOrder(params?.ColumnNames, columns)
        : null;
  }
  if (!params || params.ColumnWildcard) {
    const excluded = wildcard?.ExcludedColumnNames ?? [];
    const wanted = params?.ColumnWildcard?.ExcludedColumnNames;
    result.ColumnWildcard = !wildcard
      ? null
      : excluded.length > 0
        ? { ExcludedColumnNames: inOrder(wanted, excluded) }
        : {};
  }
  return result as LakeFormationDataCellsFilterUpdateParams;
}
