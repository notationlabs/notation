import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  isUnknownAfterApply,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateDataSetInput,
  UpdateDataSetInput,
  DescribeDataSetOutput,
} from "@notation/blueprints-aws-quicksight";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { quickSightClient } from "src/resources/quicksight/client";
import { withoutOutputs } from "src/resources/utils/without-outputs";
import {
  replaceTags,
  tagList,
  tagTarget,
  tagsOfList,
} from "src/resources/utils/tags";

const values = (
  await optionalPackage(
    "quicksight",
    () => import("@notation/blueprints-aws-quicksight/data-set"),
  )
).values;

export type QuickSightDataSetKey = {
  AwsAccountId: string;
  DataSetId: string;
};

export type QuickSightDataSetCreateParams = {
  AwsAccountId: string;
  DataSetId: string;
  Name: string;
  PhysicalTableMap: v.InferOutput<
    (typeof quickSightDataSetItems)["PhysicalTableMap"]["value"]
  >;
  LogicalTableMap?: v.InferOutput<
    (typeof quickSightDataSetItems)["LogicalTableMap"]["value"]
  >;
  ImportMode: (typeof values)["ImportMode"][number];
  ColumnGroups?: v.InferOutput<
    (typeof quickSightDataSetItems)["ColumnGroups"]["value"]
  >;
  FieldFolders?: v.InferOutput<
    (typeof quickSightDataSetItems)["FieldFolders"]["value"]
  >;
  Permissions?: v.InferOutput<
    (typeof quickSightDataSetItems)["Permissions"]["value"]
  >;
  RowLevelPermissionDataSet?: v.InferOutput<
    (typeof quickSightDataSetItems)["RowLevelPermissionDataSet"]["value"]
  >;
  RowLevelPermissionTagConfiguration?: v.InferOutput<
    (typeof quickSightDataSetItems)["RowLevelPermissionTagConfiguration"]["value"]
  >;
  ColumnLevelPermissionRules?: v.InferOutput<
    (typeof quickSightDataSetItems)["ColumnLevelPermissionRules"]["value"]
  >;
  Tags?: Record<string, string>;
  DataSetUsageConfiguration?: v.InferOutput<
    (typeof quickSightDataSetItems)["DataSetUsageConfiguration"]["value"]
  >;
  DatasetParameters?: v.InferOutput<
    (typeof quickSightDataSetItems)["DatasetParameters"]["value"]
  >;
  FolderArns?: Array<string>;
  PerformanceConfiguration?: v.InferOutput<
    (typeof quickSightDataSetItems)["PerformanceConfiguration"]["value"]
  >;
  UseAs?: (typeof values)["UseAs"][number];
  UnmaterializedCalculatedColumns?: v.InferOutput<
    (typeof quickSightDataSetItems)["UnmaterializedCalculatedColumns"]["value"]
  >;
};

export type QuickSightDataSetUpdateParams = {
  Name: string;
  PhysicalTableMap: v.InferOutput<
    (typeof quickSightDataSetItems)["PhysicalTableMap"]["value"]
  >;
  LogicalTableMap?: v.InferOutput<
    (typeof quickSightDataSetItems)["LogicalTableMap"]["value"]
  >;
  ImportMode: (typeof values)["ImportMode"][number];
  ColumnGroups?: v.InferOutput<
    (typeof quickSightDataSetItems)["ColumnGroups"]["value"]
  >;
  FieldFolders?: v.InferOutput<
    (typeof quickSightDataSetItems)["FieldFolders"]["value"]
  >;
  RowLevelPermissionDataSet?: v.InferOutput<
    (typeof quickSightDataSetItems)["RowLevelPermissionDataSet"]["value"]
  >;
  RowLevelPermissionTagConfiguration?: v.InferOutput<
    (typeof quickSightDataSetItems)["RowLevelPermissionTagConfiguration"]["value"]
  >;
  ColumnLevelPermissionRules?: v.InferOutput<
    (typeof quickSightDataSetItems)["ColumnLevelPermissionRules"]["value"]
  >;
  Tags?: Record<string, string>;
  DataSetUsageConfiguration?: v.InferOutput<
    (typeof quickSightDataSetItems)["DataSetUsageConfiguration"]["value"]
  >;
  DatasetParameters?: v.InferOutput<
    (typeof quickSightDataSetItems)["DatasetParameters"]["value"]
  >;
  PerformanceConfiguration?: v.InferOutput<
    (typeof quickSightDataSetItems)["PerformanceConfiguration"]["value"]
  >;
  UnmaterializedCalculatedColumns?: v.InferOutput<
    (typeof quickSightDataSetItems)["UnmaterializedCalculatedColumns"]["value"]
  >;
};

export type QuickSightDataSetReadResult = {
  Arn?: string;
};

export type QuickSightDataSetSchema = {
  Key: QuickSightDataSetKey;
  CreateParams: QuickSightDataSetCreateParams;
  UpdateParams: QuickSightDataSetUpdateParams;
  ReadResult: QuickSightDataSetReadResult;
};

const quickSightDataSet = resource<QuickSightDataSetSchema>({
  type: "aws/quicksight/QuickSightDataSet",
  provider: "@notation/aws/resources/quicksight",
  deletes: "imported data and refresh schedules",
  requireCreateResult: true,
  untested: true,
});

const quickSightDataSetItems = {
  /**
   * The Amazon Web Services account ID.
   *
   * Constraint: 12 characters, matching ^[0-9]{12}$
   */
  AwsAccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  /** An ID for the dataset that you want to create. */
  DataSetId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The display name for the dataset.
   *
   * Constraint: 1 to 128 characters
   */
  Name: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /**
   * Declares the physical tables that are available in the underlying data sources.
   *
   * Constraint: 0 to 32 entries
   */
  PhysicalTableMap: {
    propertyType: "param",
    presence: "required",
    value: v.record(
      v.string(),
      v.union([
        v.strictObject({
          /** A physical table type for relational data sources. */
          RelationalTable: v.object({
            /** The Amazon Resource Name (ARN) for the data source. */
            DataSourceArn: v.string(),
            /**
             * The catalog associated with a table.
             *
             * Constraint: 0 to 256 characters
             */
            Catalog: v.optional(v.string()),
            /**
             * The schema name.
             *
             * Constraint: 0 to 256 characters
             */
            Schema: v.optional(v.string()),
            /**
             * The name of the relational table.
             *
             * Constraint: 1 to 256 characters
             */
            Name: v.string(),
            /**
             * The column schema of the table.
             *
             * Constraint: 0 to 2048 entries
             */
            InputColumns: v.array(
              v.object({
                /**
                 * The name of this column in the underlying data source.
                 *
                 * Constraint: 1 to 128 characters
                 */
                Name: v.string(),
                /**
                 * A unique identifier for the input column.
                 *
                 * Constraint: 1 to 256 characters
                 */
                Id: v.optional(v.string()),
                /** The data type of the column. */
                Type: v.picklist(
                  values[
                    "PhysicalTableMap[].RelationalTable.InputColumns[].Type"
                  ],
                ),
                /** The sub data type of the column. */
                SubType: v.optional(
                  v.picklist(
                    values[
                      "PhysicalTableMap[].RelationalTable.InputColumns[].SubType"
                    ],
                  ),
                ),
              }),
            ),
          }),
        }),
        v.strictObject({
          /** A physical table type built from the results of the custom SQL query. */
          CustomSql: v.object({
            /** The Amazon Resource Name (ARN) of the data source. */
            DataSourceArn: v.string(),
            /**
             * A display name for the SQL query result.
             *
             * Constraint: 1 to 128 characters
             */
            Name: v.string(),
            /**
             * The SQL query.
             *
             * Constraint: 1 to 168000 characters
             */
            SqlQuery: v.string(),
            /**
             * The column schema from the SQL query result set.
             *
             * Constraint: 0 to 2048 entries
             */
            Columns: v.optional(
              v.array(
                v.object({
                  /**
                   * The name of this column in the underlying data source.
                   *
                   * Constraint: 1 to 128 characters
                   */
                  Name: v.string(),
                  /**
                   * A unique identifier for the input column.
                   *
                   * Constraint: 1 to 256 characters
                   */
                  Id: v.optional(v.string()),
                  /** The data type of the column. */
                  Type: v.picklist(
                    values["PhysicalTableMap[].CustomSql.Columns[].Type"],
                  ),
                  /** The sub data type of the column. */
                  SubType: v.optional(
                    v.picklist(
                      values["PhysicalTableMap[].CustomSql.Columns[].SubType"],
                    ),
                  ),
                }),
              ),
            ),
          }),
        }),
        v.strictObject({
          /** A physical table type for an S3 data source. */
          S3Source: v.object({
            /** The Amazon Resource Name (ARN) for the data source. */
            DataSourceArn: v.string(),
            /** Information about the format for the S3 source file or files. */
            UploadSettings: v.optional(
              v.object({
                /** File format. */
                Format: v.optional(
                  v.picklist(
                    values["PhysicalTableMap[].S3Source.UploadSettings.Format"],
                  ),
                ),
                /**
                 * A row number to start reading data from.
                 *
                 * Constraint: at least 1
                 */
                StartFromRow: v.optional(v.pipe(v.number(), v.integer())),
                /** Whether the file has a header row, or the files each have a header row. */
                ContainsHeader: v.optional(v.boolean()),
                /** Text qualifier. */
                TextQualifier: v.optional(
                  v.picklist(
                    values[
                      "PhysicalTableMap[].S3Source.UploadSettings.TextQualifier"
                    ],
                  ),
                ),
                /**
                 * The delimiter between values in the file.
                 *
                 * Constraint: 1 characters
                 */
                Delimiter: v.optional(v.string()),
                /** A custom cell address range for Excel files, specifying which cells to import from the spreadsheet. */
                CustomCellAddressRange: v.optional(v.string()),
              }),
            ),
            /**
             * A physical table type for an S3 data source.
             *
             * Constraint: 0 to 2048 entries
             */
            InputColumns: v.array(
              v.object({
                /**
                 * The name of this column in the underlying data source.
                 *
                 * Constraint: 1 to 128 characters
                 */
                Name: v.string(),
                /**
                 * A unique identifier for the input column.
                 *
                 * Constraint: 1 to 256 characters
                 */
                Id: v.optional(v.string()),
                /** The data type of the column. */
                Type: v.picklist(
                  values["PhysicalTableMap[].S3Source.InputColumns[].Type"],
                ),
                /** The sub data type of the column. */
                SubType: v.optional(
                  v.picklist(
                    values[
                      "PhysicalTableMap[].S3Source.InputColumns[].SubType"
                    ],
                  ),
                ),
              }),
            ),
          }),
        }),
        v.strictObject({
          /** A physical table type for Software-as-a-Service (SaaS) sources. */
          SaaSTable: v.object({
            /** The Amazon Resource Name (ARN) of the SaaS data source. */
            DataSourceArn: v.string(),
            /**
             * The hierarchical path to the table within the SaaS data source.
             *
             * Constraint: 1 to 32 entries
             */
            TablePath: v.array(
              v.object({
                /**
                 * The name of the path element.
                 *
                 * Constraint: 1 to 256 characters
                 */
                Name: v.optional(v.string()),
                /**
                 * The unique identifier of the path element.
                 *
                 * Constraint: 1 to 256 characters
                 */
                Id: v.optional(v.string()),
              }),
            ),
            /**
             * The list of input columns available from the SaaS table.
             *
             * Constraint: 0 to 2048 entries
             */
            InputColumns: v.array(
              v.object({
                /**
                 * The name of this column in the underlying data source.
                 *
                 * Constraint: 1 to 128 characters
                 */
                Name: v.string(),
                /**
                 * A unique identifier for the input column.
                 *
                 * Constraint: 1 to 256 characters
                 */
                Id: v.optional(v.string()),
                /** The data type of the column. */
                Type: v.picklist(
                  values["PhysicalTableMap[].SaaSTable.InputColumns[].Type"],
                ),
                /** The sub data type of the column. */
                SubType: v.optional(
                  v.picklist(
                    values[
                      "PhysicalTableMap[].SaaSTable.InputColumns[].SubType"
                    ],
                  ),
                ),
              }),
            ),
          }),
        }),
        v.strictObject({
          /** A physical table type for a file data source. */
          FileSource: v.object({
            /** The Amazon Resource Name (ARN) for the data source. */
            DataSourceArn: v.string(),
            /** Information about the format for the source file. */
            UploadSettings: v.optional(
              v.object({
                /** File format. */
                Format: v.optional(
                  v.picklist(
                    values[
                      "PhysicalTableMap[].FileSource.UploadSettings.Format"
                    ],
                  ),
                ),
                /**
                 * A row number to start reading data from.
                 *
                 * Constraint: at least 1
                 */
                StartFromRow: v.optional(v.pipe(v.number(), v.integer())),
                /** Whether the file has a header row, or the files each have a header row. */
                ContainsHeader: v.optional(v.boolean()),
                /** Text qualifier. */
                TextQualifier: v.optional(
                  v.picklist(
                    values[
                      "PhysicalTableMap[].FileSource.UploadSettings.TextQualifier"
                    ],
                  ),
                ),
                /**
                 * The delimiter between values in the file.
                 *
                 * Constraint: 1 characters
                 */
                Delimiter: v.optional(v.string()),
                /** A custom cell address range for Excel files, specifying which cells to import from the spreadsheet. */
                CustomCellAddressRange: v.optional(v.string()),
              }),
            ),
            /** The zero-based index of the sheet to use within the file. */
            SheetIndex: v.pipe(v.number(), v.integer()),
            /**
             * The column schema of the file.
             *
             * Constraint: 0 to 2048 entries
             */
            InputColumns: v.array(
              v.object({
                /**
                 * The name of this column in the underlying data source.
                 *
                 * Constraint: 1 to 128 characters
                 */
                Name: v.string(),
                /**
                 * A unique identifier for the input column.
                 *
                 * Constraint: 1 to 256 characters
                 */
                Id: v.optional(v.string()),
                /** The data type of the column. */
                Type: v.picklist(
                  values["PhysicalTableMap[].FileSource.InputColumns[].Type"],
                ),
                /** The sub data type of the column. */
                SubType: v.optional(
                  v.picklist(
                    values[
                      "PhysicalTableMap[].FileSource.InputColumns[].SubType"
                    ],
                  ),
                ),
              }),
            ),
          }),
        }),
      ]),
    ),
  },
  /**
   * Configures the combination and transformation of the data from the physical tables.
   *
   * Constraint: 1 to 64 entries
   */
  LogicalTableMap: {
    propertyType: "param",
    presence: "optional",
    value: v.record(
      v.string(),
      v.object({
        /**
         * A display name for the logical table.
         *
         * Constraint: 1 to 64 characters
         */
        Alias: v.string(),
        /**
         * Transform operations that act on this logical table.
         *
         * Constraint: 1 to 2048 entries
         */
        DataTransforms: v.optional(
          v.array(
            v.union([
              v.strictObject({
                /** An operation that projects columns. */
                ProjectOperation: v.object({
                  /**
                   * Alias for this operation.
                   *
                   * Constraint: 1 to 64 characters
                   */
                  Alias: v.optional(v.string()),
                  /** The source transform operation that provides input data for column projection. */
                  Source: v.optional(
                    v.pipe(
                      v.any(),
                      v.check(
                        (value) => value?.["ColumnIdMappings"] === undefined,
                        "This resource doesn't support ColumnIdMappings",
                      ),
                      v.object({
                        /**
                         * The identifier of the transform operation that provides input data.
                         *
                         * Constraint: 1 to 64 characters, matching ^[0-9a-zA-Z-]*$
                         */
                        TransformOperationId: v.string(),
                      }),
                    ),
                  ),
                  /**
                   * Projected columns.
                   *
                   * Constraint: 0 to 2048 entries
                   */
                  ProjectedColumns: v.array(v.string()),
                }),
              }),
              v.strictObject({
                /** An operation that filters rows based on some condition. */
                FilterOperation: v.object({
                  /**
                   * An expression that must evaluate to a Boolean value.
                   *
                   * Constraint: 1 to 4096 characters
                   */
                  ConditionExpression: v.optional(v.string()),
                  /** A string-based filter condition within a filter operation. */
                  StringFilterCondition: v.optional(
                    v.pipe(
                      v.any(),
                      v.check(
                        (value) =>
                          value?.["ComparisonFilterCondition"] === undefined,
                        "This resource doesn't support ComparisonFilterCondition",
                      ),
                      v.check(
                        (value) => value?.["ListFilterCondition"] === undefined,
                        "This resource doesn't support ListFilterCondition",
                      ),
                      v.object({
                        /**
                         * The name of the string column to filter.
                         *
                         * Constraint: 1 to 128 characters
                         */
                        ColumnName: v.optional(v.string()),
                      }),
                    ),
                  ),
                  /** A numeric-based filter condition within a filter operation. */
                  NumericFilterCondition: v.optional(
                    v.pipe(
                      v.any(),
                      v.check(
                        (value) =>
                          value?.["ComparisonFilterCondition"] === undefined,
                        "This resource doesn't support ComparisonFilterCondition",
                      ),
                      v.check(
                        (value) =>
                          value?.["RangeFilterCondition"] === undefined,
                        "This resource doesn't support RangeFilterCondition",
                      ),
                      v.object({
                        /**
                         * The name of the numeric column to filter.
                         *
                         * Constraint: 1 to 128 characters
                         */
                        ColumnName: v.optional(v.string()),
                      }),
                    ),
                  ),
                  /** A date-based filter condition within a filter operation. */
                  DateFilterCondition: v.optional(
                    v.pipe(
                      v.any(),
                      v.check(
                        (value) =>
                          value?.["ComparisonFilterCondition"] === undefined,
                        "This resource doesn't support ComparisonFilterCondition",
                      ),
                      v.check(
                        (value) =>
                          value?.["RangeFilterCondition"] === undefined,
                        "This resource doesn't support RangeFilterCondition",
                      ),
                      v.object({
                        /**
                         * The name of the date column to filter.
                         *
                         * Constraint: 1 to 128 characters
                         */
                        ColumnName: v.optional(v.string()),
                      }),
                    ),
                  ),
                }),
              }),
              v.strictObject({
                /** An operation that creates calculated columns. */
                CreateColumnsOperation: v.object({
                  /**
                   * Alias for this operation.
                   *
                   * Constraint: 1 to 64 characters
                   */
                  Alias: v.optional(v.string()),
                  /** The source transform operation that provides input data for creating new calculated columns. */
                  Source: v.optional(
                    v.pipe(
                      v.any(),
                      v.check(
                        (value) => value?.["ColumnIdMappings"] === undefined,
                        "This resource doesn't support ColumnIdMappings",
                      ),
                      v.object({
                        /**
                         * The identifier of the transform operation that provides input data.
                         *
                         * Constraint: 1 to 64 characters, matching ^[0-9a-zA-Z-]*$
                         */
                        TransformOperationId: v.string(),
                      }),
                    ),
                  ),
                  /**
                   * Calculated columns to create.
                   *
                   * Constraint: 0 to 256 entries
                   */
                  Columns: v.array(
                    v.object({
                      /**
                       * Column name.
                       *
                       * Constraint: 1 to 128 characters
                       */
                      ColumnName: v.string(),
                      /**
                       * A unique ID to identify a calculated column.
                       *
                       * Constraint: 1 to 256 characters
                       */
                      ColumnId: v.string(),
                      /**
                       * An expression that defines the calculated column.
                       *
                       * Constraint: 1 to 250000 characters
                       */
                      Expression: v.string(),
                    }),
                  ),
                }),
              }),
              v.strictObject({
                /** An operation that renames a column. */
                RenameColumnOperation: v.object({
                  /**
                   * The name of the column to be renamed.
                   *
                   * Constraint: 1 to 128 characters
                   */
                  ColumnName: v.string(),
                  /**
                   * The new name for the column.
                   *
                   * Constraint: 1 to 128 characters
                   */
                  NewColumnName: v.string(),
                }),
              }),
              v.strictObject({
                /** A transform operation that casts a column to a different type. */
                CastColumnTypeOperation: v.object({
                  /**
                   * Column name.
                   *
                   * Constraint: 1 to 128 characters
                   */
                  ColumnName: v.string(),
                  /** New column data type. */
                  NewColumnType: v.picklist(
                    values[
                      "LogicalTableMap[].DataTransforms[].CastColumnTypeOperation.NewColumnType"
                    ],
                  ),
                  /** The sub data type of the new column. */
                  SubType: v.optional(
                    v.picklist(
                      values[
                        "LogicalTableMap[].DataTransforms[].CastColumnTypeOperation.SubType"
                      ],
                    ),
                  ),
                  /**
                   * When casting a column from string to datetime type, you can supply a string in a format supported by Quick Sight to denote the source data format.
                   *
                   * Constraint: 0 to 32 characters
                   */
                  Format: v.optional(v.string()),
                }),
              }),
              v.strictObject({
                /** An operation that tags a column with additional information. */
                TagColumnOperation: v.object({
                  /**
                   * The column that this operation acts on.
                   *
                   * Constraint: 1 to 128 characters
                   */
                  ColumnName: v.string(),
                  /**
                   * The dataset column tag, currently only used for geospatial type tagging.
                   *
                   * Constraint: 1 to 16 entries
                   */
                  Tags: v.array(
                    v.pipe(
                      v.any(),
                      v.check(
                        (value) => value?.["ColumnDescription"] === undefined,
                        "This resource doesn't support ColumnDescription",
                      ),
                      v.object({
                        /** A geospatial role for a column. */
                        ColumnGeographicRole: v.optional(
                          v.picklist(
                            values[
                              "LogicalTableMap[].DataTransforms[].TagColumnOperation.Tags[].ColumnGeographicRole"
                            ],
                          ),
                        ),
                      }),
                    ),
                  ),
                }),
              }),
              v.strictObject({
                UntagColumnOperation: v.object({
                  /**
                   * The column that this operation acts on.
                   *
                   * Constraint: 1 to 128 characters
                   */
                  ColumnName: v.string(),
                  /** The column tags to remove from this column. */
                  TagNames: v.array(
                    v.picklist(
                      values[
                        "LogicalTableMap[].DataTransforms[].UntagColumnOperation.TagNames"
                      ],
                    ),
                  ),
                }),
              }),
              v.strictObject({
                OverrideDatasetParameterOperation: v.object({
                  /**
                   * The name of the parameter to be overridden with different values.
                   *
                   * Constraint: 1 to 2048 characters, matching ^[a-zA-Z0-9]+$
                   */
                  ParameterName: v.string(),
                  /**
                   * The new name for the parameter.
                   *
                   * Constraint: 1 to 2048 characters, matching ^[a-zA-Z0-9]+$
                   */
                  NewParameterName: v.optional(v.string()),
                  /** The new default values for the parameter. */
                  NewDefaultValues: v.optional(
                    v.object({
                      /**
                       * A list of static default values for a given string parameter.
                       *
                       * Constraint: 1 to 32 entries, each entry 0 to 512 characters
                       */
                      StringStaticValues: v.optional(v.array(v.string())),
                      /**
                       * A list of static default values for a given decimal parameter.
                       *
                       * Constraint: 1 to 32 entries
                       */
                      DecimalStaticValues: v.optional(v.array(v.number())),
                      /**
                       * A list of static default values for a given date time parameter.
                       *
                       * Constraint: 1 to 32 entries
                       */
                      DateTimeStaticValues: v.optional(v.array(v.date())),
                      /**
                       * A list of static default values for a given integer parameter.
                       *
                       * Constraint: 1 to 32 entries
                       */
                      IntegerStaticValues: v.optional(
                        v.array(v.pipe(v.number(), v.integer())),
                      ),
                    }),
                  ),
                }),
              }),
            ]),
          ),
        ),
        /** Source of this logical table. */
        Source: v.object({
          /** Specifies the result of a join of two logical tables. */
          JoinInstruction: v.optional(
            v.object({
              /**
               * The operand on the left side of a join.
               *
               * Constraint: 1 to 64 characters, matching ^[0-9a-zA-Z-]*$
               */
              LeftOperand: v.string(),
              /**
               * The operand on the right side of a join.
               *
               * Constraint: 1 to 64 characters, matching ^[0-9a-zA-Z-]*$
               */
              RightOperand: v.string(),
              /** Join key properties of the left operand. */
              LeftJoinKeyProperties: v.optional(
                v.object({
                  /** A value that indicates that a row in a table is uniquely identified by the columns in a join key. */
                  UniqueKey: v.optional(v.boolean()),
                }),
              ),
              /** Join key properties of the right operand. */
              RightJoinKeyProperties: v.optional(
                v.object({
                  /** A value that indicates that a row in a table is uniquely identified by the columns in a join key. */
                  UniqueKey: v.optional(v.boolean()),
                }),
              ),
              /** The type of join that it is. */
              Type: v.picklist(
                values["LogicalTableMap[].Source.JoinInstruction.Type"],
              ),
              /**
               * The join instructions provided in the ON clause of a join.
               *
               * Constraint: 1 to 512 characters
               */
              OnClause: v.string(),
            }),
          ),
          /**
           * Physical table ID.
           *
           * Constraint: 1 to 64 characters, matching ^[0-9a-zA-Z-]*$
           */
          PhysicalTableId: v.optional(v.string()),
          /** The Amazon Resource Number (ARN) of the parent dataset. */
          DataSetArn: v.optional(v.string()),
        }),
      }),
    ),
  },
  /** Indicates whether you want to import the data into SPICE. */
  ImportMode: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(values.ImportMode),
  },
  /**
   * Groupings of columns that work together in certain Amazon Quick Sight features.
   *
   * Constraint: 1 to 8 entries
   */
  ColumnGroups: {
    propertyType: "param",
    presence: "optional",
    value: v.array(
      v.object({
        /** Geospatial column group that denotes a hierarchy. */
        GeoSpatialColumnGroup: v.optional(
          v.object({
            /**
             * A display name for the hierarchy.
             *
             * Constraint: 1 to 64 characters
             */
            Name: v.string(),
            /** Country code. */
            CountryCode: v.optional(
              v.picklist(
                values["ColumnGroups[].GeoSpatialColumnGroup.CountryCode"],
              ),
            ),
            /**
             * Columns in this hierarchy.
             *
             * Constraint: 1 to 16 entries, each entry 1 to 128 characters
             */
            Columns: v.array(v.string()),
          }),
        ),
      }),
    ),
  },
  /** The folder that contains fields and nested subfolders for your dataset. */
  FieldFolders: {
    propertyType: "param",
    presence: "optional",
    value: v.record(
      v.string(),
      v.object({
        /**
         * The description for a field folder.
         *
         * Constraint: 0 to 500 characters
         */
        description: v.optional(v.string()),
        /**
         * A folder has a list of columns.
         *
         * Constraint: 0 to 5000 entries
         */
        columns: v.optional(v.array(v.string())),
      }),
    ),
  },
  /**
   * A list of resource permissions on the dataset.
   *
   * Constraint: 1 to 64 entries
   */
  Permissions: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    rejectReplace: () =>
      "Change the permissions in QuickSight instead, and leave them in the code as they are",
    value: v.array(
      v.object({
        /**
         * The Amazon Resource Name (ARN) of the principal.
         *
         * Constraint: 1 to 256 characters
         */
        Principal: v.string(),
        /**
         * The IAM action to grant or revoke permissions on.
         *
         * Constraint: 1 to 20 entries
         */
        Actions: v.array(v.string()),
      }),
    ),
  },
  /** The row-level security configuration for the data that you want to create. */
  RowLevelPermissionDataSet: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      /**
       * The namespace associated with the dataset that contains permissions for RLS.
       *
       * Constraint: 0 to 64 characters, matching ^[a-zA-Z0-9._-]*$
       */
      Namespace: v.optional(v.string()),
      /** The Amazon Resource Name (ARN) of the dataset that contains permissions for RLS. */
      Arn: v.string(),
      /** The type of permissions to use when interpreting the permissions for RLS. */
      PermissionPolicy: v.picklist(
        values["RowLevelPermissionDataSet.PermissionPolicy"],
      ),
      /** The user or group rules associated with the dataset that contains permissions for RLS. */
      FormatVersion: v.optional(
        v.picklist(values["RowLevelPermissionDataSet.FormatVersion"]),
      ),
      /** The status of the row-level security permission dataset. */
      Status: v.optional(
        v.picklist(values["RowLevelPermissionDataSet.Status"]),
      ),
    }),
  },
  /** The configuration of tags on a dataset to set row-level security. */
  RowLevelPermissionTagConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.any(),
      v.check(
        (value) => value?.["TagRuleConfigurations"] === undefined,
        "This resource doesn't support TagRuleConfigurations",
      ),
      v.object({
        /** The status of row-level security tags. */
        Status: v.optional(
          v.picklist(values["RowLevelPermissionTagConfiguration.Status"]),
        ),
        /**
         * A set of rules associated with row-level security, such as the tag names and columns that they are assigned to.
         *
         * Constraint: 1 to 50 entries
         */
        TagRules: v.array(
          v.pipe(
            v.any(),
            v.check(
              (value) => value?.["MatchAllValue"] === undefined,
              "This resource doesn't support MatchAllValue",
            ),
            v.object({
              /**
               * The unique key for a tag.
               *
               * Constraint: 1 to 128 characters
               */
              TagKey: v.string(),
              /** The column name that a tag key is assigned to. */
              ColumnName: v.string(),
              /**
               * A string that you want to use to delimit the values when you pass the values at run time.
               *
               * Constraint: 0 to 10 characters
               */
              TagMultiValueDelimiter: v.optional(v.string()),
            }),
          ),
        ),
      }),
    ),
  },
  /**
   * A set of one or more definitions of a ColumnLevelPermissionRule .
   *
   * Constraint: at least 1 entries
   */
  ColumnLevelPermissionRules: {
    propertyType: "param",
    presence: "optional",
    value: v.array(
      v.object({
        /**
         * An array of Amazon Resource Names (ARNs) for Quick Sight users or groups.
         *
         * Constraint: 1 to 100 entries
         */
        Principals: v.optional(v.array(v.string())),
        /**
         * An array of column names.
         *
         * Constraint: at least 1 entries
         */
        ColumnNames: v.optional(v.array(v.string())),
      }),
    ),
  },
  /**
   * Contains a map of the key-value pairs for the resource tag or tags assigned to the dataset.
   *
   * Constraint: 1 to 200 entries
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** The usage configuration to apply to child datasets that reference this dataset as a source. */
  DataSetUsageConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      /** An option that controls whether a child dataset of a direct query can use this dataset as a source. */
      DisableUseAsDirectQuerySource: v.optional(v.boolean()),
      /** An option that controls whether a child dataset that's stored in Quick Sight can use this dataset as a source. */
      DisableUseAsImportedSource: v.optional(v.boolean()),
    }),
  },
  /**
   * The parameter declarations of the dataset.
   *
   * Constraint: 1 to 32 entries
   */
  DatasetParameters: {
    propertyType: "param",
    presence: "optional",
    value: v.array(
      v.object({
        /** A string parameter that is created in the dataset. */
        StringDatasetParameter: v.optional(
          v.object({
            /**
             * An identifier for the string parameter that is created in the dataset.
             *
             * Constraint: 1 to 128 characters, matching ^[a-zA-Z0-9-]+$
             */
            Id: v.string(),
            /**
             * The name of the string parameter that is created in the dataset.
             *
             * Constraint: 1 to 2048 characters, matching ^[a-zA-Z0-9]+$
             */
            Name: v.string(),
            /** The value type of the dataset parameter. */
            ValueType: v.picklist(
              values["DatasetParameters[].StringDatasetParameter.ValueType"],
            ),
            /** A list of default values for a given string dataset parameter type. */
            DefaultValues: v.optional(
              v.object({
                /**
                 * A list of static default values for a given string parameter.
                 *
                 * Constraint: 1 to 32 entries, each entry 0 to 512 characters
                 */
                StaticValues: v.optional(v.array(v.string())),
              }),
            ),
          }),
        ),
        /** A decimal parameter that is created in the dataset. */
        DecimalDatasetParameter: v.optional(
          v.object({
            /**
             * An identifier for the decimal parameter created in the dataset.
             *
             * Constraint: 1 to 128 characters, matching ^[a-zA-Z0-9-]+$
             */
            Id: v.string(),
            /**
             * The name of the decimal parameter that is created in the dataset.
             *
             * Constraint: 1 to 2048 characters, matching ^[a-zA-Z0-9]+$
             */
            Name: v.string(),
            /** The value type of the dataset parameter. */
            ValueType: v.picklist(
              values["DatasetParameters[].DecimalDatasetParameter.ValueType"],
            ),
            /** A list of default values for a given decimal parameter. */
            DefaultValues: v.optional(
              v.object({
                /**
                 * A list of static default values for a given decimal parameter.
                 *
                 * Constraint: 1 to 32 entries
                 */
                StaticValues: v.optional(v.array(v.number())),
              }),
            ),
          }),
        ),
        /** An integer parameter that is created in the dataset. */
        IntegerDatasetParameter: v.optional(
          v.object({
            /**
             * An identifier for the integer parameter created in the dataset.
             *
             * Constraint: 1 to 128 characters, matching ^[a-zA-Z0-9-]+$
             */
            Id: v.string(),
            /**
             * The name of the integer parameter that is created in the dataset.
             *
             * Constraint: 1 to 2048 characters, matching ^[a-zA-Z0-9]+$
             */
            Name: v.string(),
            /** The value type of the dataset parameter. */
            ValueType: v.picklist(
              values["DatasetParameters[].IntegerDatasetParameter.ValueType"],
            ),
            /** A list of default values for a given integer parameter. */
            DefaultValues: v.optional(
              v.object({
                /**
                 * A list of static default values for a given integer parameter.
                 *
                 * Constraint: 1 to 32 entries
                 */
                StaticValues: v.optional(
                  v.array(v.pipe(v.number(), v.integer())),
                ),
              }),
            ),
          }),
        ),
        /** A date time parameter that is created in the dataset. */
        DateTimeDatasetParameter: v.optional(
          v.object({
            /**
             * An identifier for the parameter that is created in the dataset.
             *
             * Constraint: 1 to 128 characters, matching ^[a-zA-Z0-9-]+$
             */
            Id: v.string(),
            /**
             * The name of the date time parameter that is created in the dataset.
             *
             * Constraint: 1 to 2048 characters, matching ^[a-zA-Z0-9]+$
             */
            Name: v.string(),
            /** The value type of the dataset parameter. */
            ValueType: v.picklist(
              values["DatasetParameters[].DateTimeDatasetParameter.ValueType"],
            ),
            /** The time granularity of the date time parameter. */
            TimeGranularity: v.optional(
              v.picklist(
                values[
                  "DatasetParameters[].DateTimeDatasetParameter.TimeGranularity"
                ],
              ),
            ),
            /** A list of default values for a given date time parameter. */
            DefaultValues: v.optional(
              v.object({
                /**
                 * A list of static default values for a given date time parameter.
                 *
                 * Constraint: 1 to 32 entries
                 */
                StaticValues: v.optional(v.array(v.date())),
              }),
            ),
          }),
        ),
      }),
    ),
  },
  /**
   * When you create the dataset, Amazon Quick Sight adds the dataset to these folders.
   *
   * Constraint: 0 to 1 entries
   */
  FolderArns: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    rejectReplace: () =>
      "Add the dataset to a folder or remove it in QuickSight instead, and leave this value in the code as it is",
    value: v.array(v.string()),
  },
  /** The configuration for the performance optimization of the dataset that contains a UniqueKey configuration. */
  PerformanceConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      /**
       * A UniqueKey configuration.
       *
       * Constraint: 1 entries
       */
      UniqueKeys: v.optional(
        v.array(
          v.object({
            /**
             * The name of the column that is referenced in the UniqueKey configuration.
             *
             * Constraint: 1 entries, each entry 1 to 128 characters
             */
            ColumnNames: v.array(v.string()),
          }),
        ),
      ),
    }),
  },
  /** The usage of the dataset. */
  UseAs: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.UseAs),
  },
  /**
   * A list of unmaterialized calculated columns for the dataset.
   *
   * Constraint: 0 to 512 entries
   */
  UnmaterializedCalculatedColumns: {
    propertyType: "param",
    presence: "optional",
    value: v.array(
      v.object({
        /**
         * A unique ID to identify the unmaterialized calculated column.
         *
         * Constraint: 1 to 256 characters
         */
        ColumnId: v.string(),
        /**
         * The name of the unmaterialized calculated column.
         *
         * Constraint: 1 to 128 characters
         */
        ColumnName: v.string(),
        /**
         * An expression that defines the unmaterialized calculated column.
         *
         * Constraint: 1 to 250000 characters
         */
        Expression: v.string(),
        /** The data type of the unmaterialized calculated column. */
        Type: v.optional(
          v.picklist(values["UnmaterializedCalculatedColumns[].Type"]),
        ),
        /** The sub data type of the unmaterialized calculated column. */
        SubType: v.optional(
          v.picklist(values["UnmaterializedCalculatedColumns[].SubType"]),
        ),
      }),
    ),
  },
  /** The Amazon Resource Name (ARN) of the dataset. */
  Arn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

const createRequest = (
  params: QuickSightDataSetCreateParams,
): CreateDataSetInput => ({
  AwsAccountId: params.AwsAccountId,
  DataSetId: params.DataSetId,
  Name: params.Name,
  PhysicalTableMap: params.PhysicalTableMap,
  LogicalTableMap: params.LogicalTableMap,
  ImportMode: params.ImportMode,
  ColumnGroups: params.ColumnGroups,
  FieldFolders: params.FieldFolders,
  Permissions: params.Permissions,
  RowLevelPermissionDataSet: params.RowLevelPermissionDataSet,
  RowLevelPermissionTagConfiguration: params.RowLevelPermissionTagConfiguration,
  ColumnLevelPermissionRules: params.ColumnLevelPermissionRules,
  DataSetUsageConfiguration: params.DataSetUsageConfiguration,
  DatasetParameters: params.DatasetParameters,
  FolderArns: params.FolderArns,
  PerformanceConfiguration: params.PerformanceConfiguration,
  UseAs: params.UseAs,
  UnmaterializedCalculatedColumns: params.UnmaterializedCalculatedColumns,
  Tags: tagList(params.Tags, "Key", "Value"),
});

const updateRequest = (
  key: QuickSightDataSetKey,
  params: QuickSightDataSetUpdateParams,
): UpdateDataSetInput => ({
  AwsAccountId: key.AwsAccountId,
  DataSetId: key.DataSetId,
  Name: params.Name,
  PhysicalTableMap: params.PhysicalTableMap,
  LogicalTableMap: params.LogicalTableMap,
  ImportMode: params.ImportMode,
  ColumnGroups: params.ColumnGroups,
  FieldFolders: params.FieldFolders,
  RowLevelPermissionDataSet: params.RowLevelPermissionDataSet,
  RowLevelPermissionTagConfiguration: params.RowLevelPermissionTagConfiguration,
  ColumnLevelPermissionRules: params.ColumnLevelPermissionRules,
  DataSetUsageConfiguration: params.DataSetUsageConfiguration,
  DatasetParameters: params.DatasetParameters,
  PerformanceConfiguration: params.PerformanceConfiguration,
  UnmaterializedCalculatedColumns: params.UnmaterializedCalculatedColumns,
});

const keyRequest = (key: QuickSightDataSetKey) => ({
  AwsAccountId: key.AwsAccountId,
  DataSetId: key.DataSetId,
});

const readParams = (output: NonNullable<DescribeDataSetOutput>) => ({
  Name: output.DataSet?.Name,
  PhysicalTableMap: output.DataSet?.PhysicalTableMap,
  LogicalTableMap: withoutOutputs(output.DataSet?.LogicalTableMap, [
    "[].DataTransforms[].ProjectOperation.Source.ColumnIdMappings",
    "[].DataTransforms[].FilterOperation.StringFilterCondition.ComparisonFilterCondition",
    "[].DataTransforms[].FilterOperation.StringFilterCondition.ListFilterCondition",
    "[].DataTransforms[].FilterOperation.NumericFilterCondition.ComparisonFilterCondition",
    "[].DataTransforms[].FilterOperation.NumericFilterCondition.RangeFilterCondition",
    "[].DataTransforms[].FilterOperation.DateFilterCondition.ComparisonFilterCondition",
    "[].DataTransforms[].FilterOperation.DateFilterCondition.RangeFilterCondition",
    "[].DataTransforms[].CreateColumnsOperation.Source.ColumnIdMappings",
    "[].DataTransforms[].TagColumnOperation.Tags[].ColumnDescription",
  ]),
  ImportMode: output.DataSet?.ImportMode,
  ColumnGroups: output.DataSet?.ColumnGroups,
  FieldFolders: output.DataSet?.FieldFolders,
  RowLevelPermissionDataSet: output.DataSet?.RowLevelPermissionDataSet,
  RowLevelPermissionTagConfiguration: withoutOutputs(
    output.DataSet?.RowLevelPermissionTagConfiguration,
    ["TagRules[].MatchAllValue", "TagRuleConfigurations"],
  ),
  ColumnLevelPermissionRules: output.DataSet?.ColumnLevelPermissionRules,
  DataSetUsageConfiguration: output.DataSet?.DataSetUsageConfiguration,
  DatasetParameters: output.DataSet?.DatasetParameters,
  PerformanceConfiguration: output.DataSet?.PerformanceConfiguration,
  UnmaterializedCalculatedColumns:
    output.DataSet?.UnmaterializedCalculatedColumns,
  Arn: output.DataSet?.Arn,
});

const readOutput = async (key: QuickSightDataSetKey) => {
  let output: DescribeDataSetOutput | undefined;
  const quickSight = quickSightClient();
  try {
    output = await quickSight.describeDataSet(keyRequest(key));
  } catch (error) {
    const known = matchError(error, quickSight.describeDataSet);
    if (known?.kind !== "not found") {
      throw mapToStandardError(error, { known });
    }
  }
  if (!output) {
    throw new ResourceNotFoundError("QuickSightDataSet was not found");
  }
  return output;
};

/**
 * Refuses an update of a dataset with settings that the resource can't manage.
 * `UpdateDataSet` has no partial updates, so it would remove them.
 */
const checkUnmanaged = async (
  key: QuickSightDataSetKey,
  params: QuickSightDataSetUpdateParams,
) => {
  const { DataSet } = await readOutput(key);
  const tags = DataSet?.RowLevelPermissionTagConfiguration;
  const unmanaged = {
    DataPrepConfiguration: DataSet?.DataPrepConfiguration,
    SemanticModelConfiguration: DataSet?.SemanticModelConfiguration,
    TagRuleConfigurations: tags?.TagRuleConfigurations?.length,
    MatchAllValue: tags?.TagRules?.find(
      (rule) => rule.MatchAllValue !== undefined,
    ),
  };
  for (const [name, value] of Object.entries(unmanaged)) {
    if (value) {
      throw new Error(
        `An update would remove the ${name} of this QuickSightDataSet, which Notation can't manage. Change the dataset in QuickSight, and then make the same change in the code.`,
      );
    }
  }
  // Without these rules, people would see data that they couldn't see before.
  const rules = {
    RowLevelPermissionDataSet: DataSet?.RowLevelPermissionDataSet,
    RowLevelPermissionTagConfiguration: tags,
    ColumnLevelPermissionRules: DataSet?.ColumnLevelPermissionRules?.length,
  };
  for (const [name, value] of Object.entries(rules)) {
    if (value && params[name as keyof typeof rules] === undefined) {
      throw new Error(
        `An update would remove the ${name} of this QuickSightDataSet, which the code doesn't have. Add it to the code, or remove it in QuickSight.`,
      );
    }
  }
};

const readTags = async (target: string) => {
  const quickSight = quickSightClient();
  try {
    return await quickSight
      .listTagsForResource({ ResourceArn: target })
      .then((output) => tagsOfList(output.Tags, "Key", "Value"));
  } catch (error) {
    const known = matchError(error, quickSight.listTagsForResource);
    throw mapToStandardError(error, { known });
  }
};

/**
 * Untested. Replacement is disabled. Creates a dataset.
 *
 * Follows the blueprint `aws/quicksight/data-set` at version 1.0.0.
 */
export const QuickSightDataSet = quickSightDataSet
  .defineSchema(quickSightDataSetItems)
  .defineOperations({
    create: async (params) => {
      const existing = await readOutput(params).catch((error) => {
        if (ResourceNotFoundError.is(error)) return undefined;
        throw error;
      });
      if (existing) {
        throw new Error("Refusing to take over an existing QuickSightDataSet.");
      }
      const quickSight = quickSightClient();
      try {
        await quickSight.createDataSet(createRequest(params));
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key) => {
      const output = await readOutput(key);
      return {
        ...key,
        ...readParams(output),
        Tags: await readTags(tagTarget(output.DataSet?.Arn, "Arn")),
      };
    },

    update: async (key, patch, params) => {
      if ("LogicalTableMap" in patch && params.LogicalTableMap === undefined)
        throw new Error(
          "AWS does not document whether an update removes this setting. Set the value that you want instead.",
        );
      if ("ColumnGroups" in patch && params.ColumnGroups === undefined)
        throw new Error(
          "AWS does not document whether an update removes this setting. Set the value that you want instead.",
        );
      if ("FieldFolders" in patch && params.FieldFolders === undefined)
        throw new Error(
          "AWS does not document whether an update removes this setting. Set the value that you want instead.",
        );
      if (
        "RowLevelPermissionDataSet" in patch &&
        params.RowLevelPermissionDataSet === undefined
      )
        throw new Error(
          "AWS does not document whether an update removes this setting. Set the value that you want instead.",
        );
      if (
        "RowLevelPermissionTagConfiguration" in patch &&
        params.RowLevelPermissionTagConfiguration === undefined
      )
        throw new Error(
          "AWS does not document whether an update removes this setting. Set the value that you want instead.",
        );
      if (
        "ColumnLevelPermissionRules" in patch &&
        params.ColumnLevelPermissionRules === undefined
      )
        throw new Error(
          "AWS does not document whether an update removes this setting. Set the value that you want instead.",
        );
      if (
        "DataSetUsageConfiguration" in patch &&
        params.DataSetUsageConfiguration === undefined
      )
        throw new Error(
          "AWS does not document whether an update removes this setting. Set the value that you want instead.",
        );
      if (
        "DatasetParameters" in patch &&
        params.DatasetParameters === undefined
      )
        throw new Error(
          "AWS does not document whether an update removes this setting. Set the value that you want instead.",
        );
      if (
        "PerformanceConfiguration" in patch &&
        params.PerformanceConfiguration === undefined
      )
        throw new Error(
          "AWS does not document whether an update removes this setting. Set the value that you want instead.",
        );
      if (
        "UnmaterializedCalculatedColumns" in patch &&
        params.UnmaterializedCalculatedColumns === undefined
      )
        throw new Error(
          "AWS does not document whether an update removes this setting. Set the value that you want instead.",
        );
      const quickSight = quickSightClient();
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        await checkUnmanaged(key, params);
        try {
          await quickSight.updateDataSet(updateRequest(key, params));
        } catch (error) {
          throw mapToStandardError(error);
        }
      }
      if (!("Tags" in patch)) return;
      const output = await readOutput(key);
      const target = tagTarget(output.DataSet?.Arn, "Arn");
      const current = await readTags(target);
      try {
        await replaceTags(current, params.Tags ?? {}, {
          untag: (keys) =>
            quickSight.untagResource({ ResourceArn: target, TagKeys: keys }),
          tag: (tags) =>
            quickSight.tagResource({
              ResourceArn: target,
              Tags: tagList(tags, "Key", "Value") ?? [],
            }),
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async (key) => {
      const quickSight = quickSightClient();
      try {
        await quickSight.deleteDataSet(keyRequest(key));
      } catch (error) {
        const known = matchError(error, quickSight.deleteDataSet);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace)
        return "Replacing this QuickSightDataSet would delete its imported data and refresh schedules.";
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      if (
        previous.LogicalTableMap !== undefined &&
        desired.LogicalTableMap === undefined
      )
        return "AWS does not document whether an update removes this setting. Set the value that you want instead.";
      if (
        previous.ColumnGroups !== undefined &&
        desired.ColumnGroups === undefined
      )
        return "AWS does not document whether an update removes this setting. Set the value that you want instead.";
      if (
        previous.FieldFolders !== undefined &&
        desired.FieldFolders === undefined
      )
        return "AWS does not document whether an update removes this setting. Set the value that you want instead.";
      if (
        previous.RowLevelPermissionDataSet !== undefined &&
        desired.RowLevelPermissionDataSet === undefined
      )
        return "AWS does not document whether an update removes this setting. Set the value that you want instead.";
      if (
        previous.RowLevelPermissionTagConfiguration !== undefined &&
        desired.RowLevelPermissionTagConfiguration === undefined
      )
        return "AWS does not document whether an update removes this setting. Set the value that you want instead.";
      if (
        previous.ColumnLevelPermissionRules !== undefined &&
        desired.ColumnLevelPermissionRules === undefined
      )
        return "AWS does not document whether an update removes this setting. Set the value that you want instead.";
      if (
        previous.DataSetUsageConfiguration !== undefined &&
        desired.DataSetUsageConfiguration === undefined
      )
        return "AWS does not document whether an update removes this setting. Set the value that you want instead.";
      if (
        previous.DatasetParameters !== undefined &&
        desired.DatasetParameters === undefined
      )
        return "AWS does not document whether an update removes this setting. Set the value that you want instead.";
      if (
        previous.PerformanceConfiguration !== undefined &&
        desired.PerformanceConfiguration === undefined
      )
        return "AWS does not document whether an update removes this setting. Set the value that you want instead.";
      if (
        previous.UnmaterializedCalculatedColumns !== undefined &&
        desired.UnmaterializedCalculatedColumns === undefined
      )
        return "AWS does not document whether an update removes this setting. Set the value that you want instead.";
      return undefined;
    },
  });

export type QuickSightDataSetInstance = InstanceType<typeof QuickSightDataSet>;
