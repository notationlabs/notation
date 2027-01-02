import * as v from "valibot";
import { optionalPackage } from "src/resources/utils/optional-package";

export const values = (
  await optionalPackage(
    "firehose",
    () => import("@notation/blueprints-aws-firehose/delivery-stream"),
  )
).values;

const text = (min: number, max: number) =>
  v.pipe(v.string(), v.minLength(min), v.maxLength(max));
const optionalText = (min: number, max: number) => v.optional(text(min, max));
const optionalBoolean = v.optional(v.boolean());
const count = (min: number, max = Infinity) =>
  v.optional(v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max)));
const fraction = v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1)));
const arn = text(1, 512);

// -- Shared by several destinations --

const bufferingHints = (sizes: [number, number], seconds: number) =>
  v.optional(
    v.strictObject({
      SizeInMBs: count(...sizes),
      IntervalInSeconds: count(0, seconds),
    }),
  );

const retryOptions = v.optional(
  v.strictObject({
    /** How many seconds Firehose tries again. 0 turns the retries off. */
    DurationInSeconds: count(0, 7200),
  }),
);

const cloudWatchLoggingOptions = v.optional(
  v.strictObject({
    Enabled: optionalBoolean,
    LogGroupName: optionalText(0, 512),
    LogStreamName: optionalText(0, 512),
  }),
);

const processingConfiguration = v.optional(
  v.strictObject({
    Enabled: optionalBoolean,
    /** What Firehose does with the records before the delivery, in order. */
    Processors: v.optional(
      v.array(
        v.strictObject({
          Type: v.picklist(
            values[
              "ExtendedS3DestinationConfiguration.ProcessingConfiguration.Processors[].Type"
            ],
          ),
          Parameters: v.optional(
            v.array(
              v.strictObject({
                ParameterName: v.picklist(
                  values[
                    "ExtendedS3DestinationConfiguration.ProcessingConfiguration.Processors[].Parameters[].ParameterName"
                  ],
                ),
                ParameterValue: text(1, 5120),
              }),
            ),
          ),
        }),
      ),
    ),
  }),
);

const s3Members = {
  /** The role that can write to the bucket. */
  RoleARN: arn,
  BucketARN: text(1, 2048),
  Prefix: optionalText(0, 1024),
  ErrorOutputPrefix: optionalText(0, 1024),
  BufferingHints: bufferingHints([1, 128], 900),
  CompressionFormat: v.optional(
    v.picklist(values["ExtendedS3DestinationConfiguration.CompressionFormat"]),
  ),
  EncryptionConfiguration: v.optional(
    v.union([
      v.strictObject({ NoEncryptionConfig: v.literal("NoEncryption") }),
      v.strictObject({
        KMSEncryptionConfig: v.strictObject({ AWSKMSKeyARN: arn }),
      }),
    ]),
  ),
  CloudWatchLoggingOptions: cloudWatchLoggingOptions,
};

/** A bucket for the records on their way, or for those that weren't delivered. */
const s3Configuration = v.strictObject(s3Members);

/** The secret in Secrets Manager with which Firehose signs in. */
const secretsManagerConfiguration = v.strictObject({
  Enabled: v.literal(true),
  SecretARN: v.pipe(
    v.string(),
    v.regex(
      /^arn:[^:]+:secretsmanager:/,
      "Expected the ARN of a Secrets Manager secret",
    ),
  ),
  /** The role that can read the secret. */
  RoleARN: v.optional(arn),
});

const vpcConfiguration = v.optional(
  v.strictObject({
    SubnetIds: v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(16)),
    RoleARN: arn,
    SecurityGroupIds: v.pipe(
      v.array(v.string()),
      v.minLength(1),
      v.maxLength(5),
    ),
  }),
);

// -- Destinations --

const extendedS3 = v.strictObject({
  ...s3Members,
  ProcessingConfiguration: processingConfiguration,
  /** Whether Firehose also keeps the records from before the processing. */
  S3BackupMode: v.optional(
    v.picklist(values["ExtendedS3DestinationConfiguration.S3BackupMode"]),
  ),
  S3BackupConfiguration: v.optional(s3Configuration),
  /** Converts JSON to Parquet or ORC. */
  DataFormatConversionConfiguration: v.optional(
    v.strictObject({
      Enabled: optionalBoolean,
      /** The Glue table that has the columns. */
      SchemaConfiguration: v.optional(
        v.strictObject({
          RoleARN: optionalText(1, 1024),
          CatalogId: optionalText(1, 1024),
          DatabaseName: optionalText(1, 1024),
          TableName: optionalText(1, 1024),
          Region: optionalText(1, 1024),
          VersionId: optionalText(1, 1024),
        }),
      ),
      InputFormatConfiguration: v.optional(
        v.strictObject({
          Deserializer: v.optional(
            v.strictObject({
              OpenXJsonSerDe: v.optional(
                v.strictObject({
                  ConvertDotsInJsonKeysToUnderscores: optionalBoolean,
                  CaseInsensitive: optionalBoolean,
                  ColumnToJsonKeyMappings: v.optional(
                    v.record(v.string(), v.string()),
                  ),
                }),
              ),
              HiveJsonSerDe: v.optional(
                v.strictObject({
                  TimestampFormats: v.optional(v.array(v.string())),
                }),
              ),
            }),
          ),
        }),
      ),
      OutputFormatConfiguration: v.optional(
        v.strictObject({
          Serializer: v.optional(
            v.strictObject({
              ParquetSerDe: v.optional(
                v.strictObject({
                  BlockSizeBytes: count(67_108_864),
                  PageSizeBytes: count(65_536),
                  Compression: v.optional(
                    v.picklist(
                      values[
                        "ExtendedS3DestinationConfiguration.DataFormatConversionConfiguration.OutputFormatConfiguration.Serializer.ParquetSerDe.Compression"
                      ],
                    ),
                  ),
                  EnableDictionaryCompression: optionalBoolean,
                  MaxPaddingBytes: count(0),
                  WriterVersion: v.optional(
                    v.picklist(
                      values[
                        "ExtendedS3DestinationConfiguration.DataFormatConversionConfiguration.OutputFormatConfiguration.Serializer.ParquetSerDe.WriterVersion"
                      ],
                    ),
                  ),
                }),
              ),
              OrcSerDe: v.optional(
                v.strictObject({
                  StripeSizeBytes: count(8_388_608),
                  BlockSizeBytes: count(67_108_864),
                  RowIndexStride: count(1000),
                  EnablePadding: optionalBoolean,
                  PaddingTolerance: fraction,
                  Compression: v.optional(
                    v.picklist(
                      values[
                        "ExtendedS3DestinationConfiguration.DataFormatConversionConfiguration.OutputFormatConfiguration.Serializer.OrcSerDe.Compression"
                      ],
                    ),
                  ),
                  BloomFilterColumns: v.optional(v.array(v.string())),
                  BloomFilterFalsePositiveProbability: fraction,
                  DictionaryKeyThreshold: fraction,
                  FormatVersion: v.optional(
                    v.picklist(
                      values[
                        "ExtendedS3DestinationConfiguration.DataFormatConversionConfiguration.OutputFormatConfiguration.Serializer.OrcSerDe.FormatVersion"
                      ],
                    ),
                  ),
                }),
              ),
            }),
          ),
        }),
      ),
    }),
  ),
  DynamicPartitioningConfiguration: v.optional(
    v.strictObject({ Enabled: optionalBoolean, RetryOptions: retryOptions }),
  ),
  FileExtension: optionalText(0, 128),
  CustomTimeZone: optionalText(0, 50),
});

const redshift = v.strictObject({
  RoleARN: arn,
  /** The URL of the cluster or workgroup, without any options. */
  ClusterJDBCURL: v.pipe(
    text(1, 512),
    v.regex(
      /^jdbc:(redshift|postgresql):\/\/[A-Za-z0-9.-]+:\d{1,5}\/[\w$-]+$/,
      "Expected a JDBC URL that ends with the name of the database",
    ),
  ),
  CopyCommand: v.strictObject({
    DataTableName: text(1, 512),
    DataTableColumns: optionalText(0, 10_240),
    /** Options of the COPY command, such as `JSON 'auto'`. */
    CopyOptions: v.optional(
      v.pipe(
        text(0, 10_240),
        v.check(
          (options) =>
            !/credentials|access_key|secret|symmetric_key|session_token|password/i.test(
              options,
            ),
          "CopyOptions can't have a key or a password, because the state holds them as text",
        ),
      ),
    ),
  }),
  RetryOptions: retryOptions,
  S3Configuration: s3Configuration,
  ProcessingConfiguration: processingConfiguration,
  S3BackupMode: v.optional(
    v.picklist(values["RedshiftDestinationConfiguration.S3BackupMode"]),
  ),
  S3BackupConfiguration: v.optional(s3Configuration),
  CloudWatchLoggingOptions: cloudWatchLoggingOptions,
  /** The secret that has the user and the password. */
  SecretsManagerConfiguration: secretsManagerConfiguration,
});

const openSearch = v.pipe(
  v.strictObject({
    RoleARN: arn,
    /** Set either this or the ClusterEndpoint. */
    DomainARN: v.optional(arn),
    ClusterEndpoint: optionalText(1, 512),
    IndexName: text(1, 80),
    TypeName: optionalText(0, 100),
    IndexRotationPeriod: v.optional(
      v.picklist(
        values[
          "AmazonopensearchserviceDestinationConfiguration.IndexRotationPeriod"
        ],
      ),
    ),
    BufferingHints: bufferingHints([1, 100], 900),
    RetryOptions: retryOptions,
    /** It can't change. */
    S3BackupMode: v.optional(
      v.picklist(
        values["AmazonopensearchserviceDestinationConfiguration.S3BackupMode"],
      ),
    ),
    S3Configuration: s3Configuration,
    ProcessingConfiguration: processingConfiguration,
    CloudWatchLoggingOptions: cloudWatchLoggingOptions,
    /** It can't change. */
    VpcConfiguration: vpcConfiguration,
    DocumentIdOptions: v.optional(
      v.strictObject({
        DefaultDocumentIdFormat: v.picklist(
          values[
            "AmazonopensearchserviceDestinationConfiguration.DocumentIdOptions.DefaultDocumentIdFormat"
          ],
        ),
      }),
    ),
  }),
  v.check(
    (domain) =>
      (domain.DomainARN === undefined) !==
      (domain.ClusterEndpoint === undefined),
    "Expected either DomainARN or ClusterEndpoint",
  ),
);

const openSearchServerless = v.strictObject({
  RoleARN: arn,
  CollectionEndpoint: optionalText(1, 512),
  IndexName: text(1, 80),
  BufferingHints: bufferingHints([1, 100], 900),
  RetryOptions: retryOptions,
  /** It can't change. */
  S3BackupMode: v.optional(
    v.picklist(
      values["AmazonOpenSearchServerlessDestinationConfiguration.S3BackupMode"],
    ),
  ),
  S3Configuration: s3Configuration,
  ProcessingConfiguration: processingConfiguration,
  CloudWatchLoggingOptions: cloudWatchLoggingOptions,
  /** It can't change. */
  VpcConfiguration: vpcConfiguration,
});

const splunk = v.strictObject({
  HECEndpoint: text(1, 2048),
  HECEndpointType: v.picklist(
    values["SplunkDestinationConfiguration.HECEndpointType"],
  ),
  HECAcknowledgmentTimeoutInSeconds: count(180, 600),
  RetryOptions: retryOptions,
  S3BackupMode: v.optional(
    v.picklist(values["SplunkDestinationConfiguration.S3BackupMode"]),
  ),
  S3Configuration: s3Configuration,
  ProcessingConfiguration: processingConfiguration,
  CloudWatchLoggingOptions: cloudWatchLoggingOptions,
  BufferingHints: bufferingHints([1, 5], 60),
  /** The secret that has the HEC token. */
  SecretsManagerConfiguration: secretsManagerConfiguration,
});

const httpEndpoint = v.strictObject({
  EndpointConfiguration: v.strictObject({
    /** The state holds it as text, so it can't have a secret. */
    Url: v.pipe(
      text(1, 1000),
      v.regex(
        /^https:\/\/[^?#@]+$/,
        "Expected an https URL without a user, a query or a fragment, which could have a secret",
      ),
    ),
    Name: optionalText(1, 256),
  }),
  BufferingHints: bufferingHints([1, 64], 900),
  CloudWatchLoggingOptions: cloudWatchLoggingOptions,
  RequestConfiguration: v.optional(
    v.strictObject({
      ContentEncoding: v.optional(
        v.picklist(
          values[
            "HttpEndpointDestinationConfiguration.RequestConfiguration.ContentEncoding"
          ],
        ),
      ),
    }),
  ),
  ProcessingConfiguration: processingConfiguration,
  RoleARN: v.optional(arn),
  RetryOptions: retryOptions,
  S3BackupMode: v.optional(
    v.picklist(values["HttpEndpointDestinationConfiguration.S3BackupMode"]),
  ),
  S3Configuration: s3Configuration,
  /** The secret that has the access key, if the endpoint needs one. */
  SecretsManagerConfiguration: v.optional(secretsManagerConfiguration),
});

const snowflake = v.strictObject({
  AccountUrl: text(24, 2048),
  Database: text(1, 255),
  Schema: text(1, 255),
  Table: text(1, 255),
  SnowflakeRoleConfiguration: v.optional(
    v.strictObject({
      Enabled: optionalBoolean,
      SnowflakeRole: optionalText(1, 255),
    }),
  ),
  DataLoadingOption: v.optional(
    v.picklist(values["SnowflakeDestinationConfiguration.DataLoadingOption"]),
  ),
  MetaDataColumnName: optionalText(1, 255),
  ContentColumnName: optionalText(1, 255),
  /** It can't change. */
  SnowflakeVpcConfiguration: v.optional(
    v.strictObject({ PrivateLinkVpceId: text(47, 255) }),
  ),
  CloudWatchLoggingOptions: cloudWatchLoggingOptions,
  ProcessingConfiguration: processingConfiguration,
  RoleARN: arn,
  RetryOptions: retryOptions,
  S3BackupMode: v.optional(
    v.picklist(values["SnowflakeDestinationConfiguration.S3BackupMode"]),
  ),
  S3Configuration: s3Configuration,
  /** The secret that has the user and the private key. */
  SecretsManagerConfiguration: secretsManagerConfiguration,
  BufferingHints: bufferingHints([1, 128], 900),
});

const iceberg = v.strictObject({
  DestinationTableConfigurationList: v.optional(
    v.array(
      v.strictObject({
        DestinationTableName: text(1, 255),
        DestinationDatabaseName: text(1, 255),
        UniqueKeys: v.optional(v.array(v.string())),
        PartitionSpec: v.optional(
          v.strictObject({
            Identity: v.optional(
              v.array(v.strictObject({ SourceName: text(1, 1024) })),
            ),
          }),
        ),
        S3ErrorOutputPrefix: optionalText(0, 1024),
      }),
    ),
  ),
  SchemaEvolutionConfiguration: v.optional(
    v.strictObject({ Enabled: v.boolean() }),
  ),
  TableCreationConfiguration: v.optional(
    v.strictObject({ Enabled: v.boolean() }),
  ),
  BufferingHints: bufferingHints([1, 128], 900),
  CloudWatchLoggingOptions: cloudWatchLoggingOptions,
  ProcessingConfiguration: processingConfiguration,
  S3BackupMode: v.optional(
    v.picklist(values["IcebergDestinationConfiguration.S3BackupMode"]),
  ),
  RetryOptions: retryOptions,
  RoleARN: arn,
  /** Whether Firehose only inserts rows, and never updates or deletes them. */
  AppendOnly: optionalBoolean,
  CatalogConfiguration: v.strictObject({
    CatalogARN: v.optional(arn),
    WarehouseLocation: optionalText(1, 2048),
  }),
  S3Configuration: s3Configuration,
});

export const destinationValues = {
  ExtendedS3DestinationConfiguration: extendedS3,
  RedshiftDestinationConfiguration: redshift,
  AmazonopensearchserviceDestinationConfiguration: openSearch,
  AmazonOpenSearchServerlessDestinationConfiguration: openSearchServerless,
  SplunkDestinationConfiguration: splunk,
  HttpEndpointDestinationConfiguration: httpEndpoint,
  SnowflakeDestinationConfiguration: snowflake,
  IcebergDestinationConfiguration: iceberg,
};

export type DestinationName = keyof typeof destinationValues;

export type Destinations = {
  [Name in DestinationName]?: v.InferOutput<(typeof destinationValues)[Name]>;
};

// -- Sources --

export const sourceValues = {
  DirectPutSourceConfiguration: v.strictObject({
    /** How many MB a second you expect. Firehose uses it only as a hint. */
    ThroughputHintInMBs: v.pipe(
      v.number(),
      v.integer(),
      v.minValue(1),
      v.maxValue(100),
    ),
  }),
  KinesisStreamSourceConfiguration: v.strictObject({
    KinesisStreamARN: arn,
    /** The role that can read the stream. */
    RoleARN: arn,
  }),
  MSKSourceConfiguration: v.strictObject({
    MSKClusterARN: arn,
    TopicName: text(1, 255),
    AuthenticationConfiguration: v.strictObject({
      RoleARN: arn,
      Connectivity: v.picklist(
        values[
          "MSKSourceConfiguration.AuthenticationConfiguration.Connectivity"
        ],
      ),
    }),
    ReadFromTimestamp: v.optional(v.date()),
  }),
  DatabaseSourceConfiguration: v.strictObject({
    Type: v.picklist(values["DatabaseSourceConfiguration.Type"]),
    Endpoint: text(1, 255),
    Port: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(65_535)),
    SSLMode: v.optional(
      v.picklist(values["DatabaseSourceConfiguration.SSLMode"]),
    ),
    Databases: patterns(),
    Tables: patterns(),
    Columns: v.optional(patterns()),
    SurrogateKeys: v.optional(v.array(v.string())),
    /** The table in which Firehose tracks its progress. */
    SnapshotWatermarkTable: text(1, 129),
    DatabaseSourceAuthenticationConfiguration: v.strictObject({
      SecretsManagerConfiguration: secretsManagerConfiguration,
    }),
    DatabaseSourceVPCConfiguration: v.strictObject({
      VpcEndpointServiceName: text(47, 255),
    }),
  }),
};

function patterns() {
  return v.strictObject({
    Include: v.optional(v.array(v.string())),
    Exclude: v.optional(v.array(v.string())),
  });
}

export type Sources = {
  [Name in keyof typeof sourceValues]?: v.InferOutput<
    (typeof sourceValues)[Name]
  >;
};
