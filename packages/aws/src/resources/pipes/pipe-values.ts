import * as v from "valibot";
import { optionalPackage } from "src/resources/utils/optional-package";

export const values = (
  await optionalPackage(
    "pipes",
    () => import("@notation/blueprints-aws-pipes/pipe"),
  )
).values;

const text = (min: number, max: number) =>
  v.pipe(v.string(), v.minLength(min), v.maxLength(max));
const optionalText = (min: number, max: number) => v.optional(text(min, max));
const count = (min: number, max = Infinity) =>
  v.optional(v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max)));
const texts = v.optional(v.array(v.string()));
const arn = text(1, 1600);
const textMap = v.optional(v.record(v.string(), v.string()));

/**
 * Pipes takes the secrets of a source from Secrets Manager. The state holds the
 * value as text, so this refuses anything else.
 */
const secretArn = v.pipe(
  v.string(),
  v.regex(
    /^arn:[^:]+:secretsmanager:/,
    "Expected the ARN of a Secrets Manager secret, not the secret itself",
  ),
  v.maxLength(1600),
);

const batching = {
  /** How many records Pipes sends at once. Pipes keeps it if it is removed. */
  BatchSize: count(1, 10_000),
  /** How many seconds Pipes waits for a full batch. */
  MaximumBatchingWindowInSeconds: count(0, 300),
};

const stream = {
  ...batching,
  /** The queue or topic that receives a description of each failed batch. */
  DeadLetterConfig: v.optional(v.strictObject({ Arn: arn })),
  /** Whether Pipes splits a failed batch and tries each half. */
  OnPartialBatchItemFailure: v.optional(
    v.picklist(
      values[
        "SourceParameters.DynamoDBStreamParameters.OnPartialBatchItemFailure"
      ],
    ),
  ),
  /** The age in seconds after which Pipes gives up a record, or -1 for never. */
  MaximumRecordAgeInSeconds: count(-1, 604_800),
  /** How often Pipes tries a failed batch again, or -1 for no limit. */
  MaximumRetryAttempts: count(-1, 10_000),
  /** How many batches of a shard Pipes sends at the same time. */
  ParallelizationFactor: count(1, 10),
};

const isPattern = (json: string) => {
  try {
    const pattern = JSON.parse(json);
    return (
      typeof pattern === "object" &&
      pattern !== null &&
      !Array.isArray(pattern) &&
      Object.keys(pattern).length > 0
    );
  } catch {
    return false;
  }
};

/** Set the parameters of the kind of source that the pipe has, if any. */
export const sourceParametersValue = v.strictObject({
  /** The events that the pipe takes. It removes other messages from a queue. */
  FilterCriteria: v.optional(
    v.strictObject({
      Filters: v.pipe(
        v.array(
          v.strictObject({
            /** An event pattern as JSON. */
            Pattern: v.pipe(
              text(1, 4096),
              v.check(isPattern, "Expected an event pattern as a JSON object"),
            ),
          }),
        ),
        v.minLength(1),
        v.maxLength(5),
      ),
    }),
  ),
  SqsQueueParameters: v.optional(v.strictObject(batching)),
  KinesisStreamParameters: v.optional(
    v.pipe(
      v.strictObject({
        ...stream,
        /** Where Pipes starts to read. It can't change. */
        StartingPosition: v.picklist(
          values["SourceParameters.KinesisStreamParameters.StartingPosition"],
        ),
        /** For the position `AT_TIMESTAMP`. It can't change. */
        StartingPositionTimestamp: v.optional(v.date()),
      }),
      v.check(
        (source) =>
          (source.StartingPosition === "AT_TIMESTAMP") ===
          (source.StartingPositionTimestamp !== undefined),
        "Set StartingPositionTimestamp only with, and always with, the StartingPosition AT_TIMESTAMP",
      ),
    ),
  ),
  DynamoDBStreamParameters: v.optional(
    v.strictObject({
      ...stream,
      /** Where Pipes starts to read. It can't change. */
      StartingPosition: v.picklist(
        values["SourceParameters.DynamoDBStreamParameters.StartingPosition"],
      ),
    }),
  ),
  ActiveMQBrokerParameters: v.optional(
    v.strictObject({
      ...batching,
      Credentials: v.strictObject({ BasicAuth: secretArn }),
      /** It can't change. */
      QueueName: text(1, 1000),
    }),
  ),
  RabbitMQBrokerParameters: v.optional(
    v.strictObject({
      ...batching,
      Credentials: v.strictObject({ BasicAuth: secretArn }),
      /** It can't change. */
      QueueName: text(1, 1000),
      /** It can't change. */
      VirtualHost: optionalText(1, 200),
    }),
  ),
  ManagedStreamingKafkaParameters: v.optional(
    v.strictObject({
      ...batching,
      /** It can't change. */
      TopicName: text(1, 249),
      /** It can't change. */
      StartingPosition: v.optional(
        v.picklist(
          values[
            "SourceParameters.ManagedStreamingKafkaParameters.StartingPosition"
          ],
        ),
      ),
      /** It can't change. */
      ConsumerGroupID: optionalText(1, 200),
      Credentials: v.optional(
        v.union([
          v.strictObject({ SaslScram512Auth: secretArn }),
          v.strictObject({ ClientCertificateTlsAuth: secretArn }),
        ]),
      ),
    }),
  ),
  /** Needs Credentials or a Vpc. */
  SelfManagedKafkaParameters: v.optional(
    v.strictObject({
      ...batching,
      /** It can't change. */
      TopicName: text(1, 249),
      /** It can't change. */
      StartingPosition: v.optional(
        v.picklist(
          values[
            "SourceParameters.SelfManagedKafkaParameters.StartingPosition"
          ],
        ),
      ),
      /** It can't change. */
      AdditionalBootstrapServers: v.optional(
        v.pipe(v.array(v.string()), v.maxLength(2)),
      ),
      /** It can't change. */
      ConsumerGroupID: optionalText(1, 200),
      Credentials: v.optional(
        v.union([
          v.strictObject({ BasicAuth: secretArn }),
          v.strictObject({ SaslScram512Auth: secretArn }),
          v.strictObject({ SaslScram256Auth: secretArn }),
          v.strictObject({ ClientCertificateTlsAuth: secretArn }),
        ]),
      ),
      /** The ARN of the secret that has the certificate. */
      ServerRootCaCertificate: v.optional(secretArn),
      Vpc: v.optional(
        v.strictObject({
          Subnets: v.optional(
            v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(16)),
          ),
          SecurityGroup: v.optional(
            v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(5)),
          ),
        }),
      ),
    }),
  ),
});

const httpParameters = v.optional(
  v.strictObject({
    /** The values for each `*` in the path of the endpoint, in order. */
    PathParameterValues: texts,
    HeaderParameters: textMap,
    QueryStringParameters: textMap,
  }),
);

const inputTemplate = optionalText(1, 8192);

export const enrichmentParametersValue = v.strictObject({
  /** What the enrichment receives, in place of the event. */
  InputTemplate: inputTemplate,
  /** For an API Gateway stage or an API destination. */
  HttpParameters: httpParameters,
});

const measureType = v.picklist(
  values[
    "TargetParameters.TimestreamParameters.SingleMeasureMappings[].MeasureValueType"
  ],
);
const invocationType = v.optional(
  v.picklist(
    values["TargetParameters.LambdaFunctionParameters.InvocationType"],
  ),
);

/** Set the parameters of the kind of target that the pipe has, if any. */
export const targetParametersValue = v.strictObject({
  /** What the target receives, in place of the event. */
  InputTemplate: inputTemplate,
  LambdaFunctionParameters: v.optional(
    v.strictObject({
      /** With `FIRE_AND_FORGET`, Pipes never tries a failed event again. */
      InvocationType: invocationType,
    }),
  ),
  StepFunctionStateMachineParameters: v.optional(
    v.strictObject({
      /** A Standard state machine needs `FIRE_AND_FORGET`. */
      InvocationType: invocationType,
    }),
  ),
  KinesisStreamParameters: v.optional(
    v.strictObject({ PartitionKey: text(0, 256) }),
  ),
  EcsTaskParameters: v.optional(
    v.strictObject({
      TaskDefinitionArn: arn,
      TaskCount: count(1),
      LaunchType: v.optional(
        v.picklist(values["TargetParameters.EcsTaskParameters.LaunchType"]),
      ),
      NetworkConfiguration: v.optional(
        v.strictObject({
          awsvpcConfiguration: v.optional(
            v.strictObject({
              Subnets: v.pipe(v.array(v.string()), v.maxLength(16)),
              SecurityGroups: v.optional(
                v.pipe(v.array(v.string()), v.maxLength(5)),
              ),
              AssignPublicIp: v.optional(
                v.picklist(
                  values[
                    "TargetParameters.EcsTaskParameters.NetworkConfiguration.awsvpcConfiguration.AssignPublicIp"
                  ],
                ),
              ),
            }),
          ),
        }),
      ),
      PlatformVersion: v.optional(v.string()),
      Group: v.optional(v.string()),
      CapacityProviderStrategy: v.optional(
        v.pipe(
          v.array(
            v.strictObject({
              capacityProvider: text(1, 255),
              weight: count(0, 1000),
              base: count(0, 100_000),
            }),
          ),
          v.maxLength(6),
        ),
      ),
      EnableECSManagedTags: v.optional(v.boolean()),
      EnableExecuteCommand: v.optional(v.boolean()),
      PlacementConstraints: v.optional(
        v.pipe(
          v.array(
            v.strictObject({
              type: v.optional(
                v.picklist(
                  values[
                    "TargetParameters.EcsTaskParameters.PlacementConstraints[].type"
                  ],
                ),
              ),
              expression: optionalText(0, 2000),
            }),
          ),
          v.maxLength(10),
        ),
      ),
      PlacementStrategy: v.optional(
        v.pipe(
          v.array(
            v.strictObject({
              type: v.optional(
                v.picklist(
                  values[
                    "TargetParameters.EcsTaskParameters.PlacementStrategy[].type"
                  ],
                ),
              ),
              field: optionalText(0, 255),
            }),
          ),
          v.maxLength(5),
        ),
      ),
      PropagateTags: v.optional(
        v.picklist(values["TargetParameters.EcsTaskParameters.PropagateTags"]),
      ),
      ReferenceId: optionalText(0, 1024),
      Overrides: v.optional(
        v.strictObject({
          ContainerOverrides: v.optional(
            v.array(
              v.strictObject({
                Command: texts,
                Cpu: count(-Infinity),
                /** The state has only a hash of each value. */
                Environment: v.optional(
                  v.array(
                    v.strictObject({
                      name: v.optional(v.string()),
                      value: v.optional(v.string()),
                    }),
                  ),
                ),
                EnvironmentFiles: v.optional(
                  v.array(
                    v.strictObject({
                      type: v.literal("s3"),
                      value: v.string(),
                    }),
                  ),
                ),
                Memory: count(-Infinity),
                MemoryReservation: count(-Infinity),
                Name: v.optional(v.string()),
                ResourceRequirements: v.optional(
                  v.array(
                    v.strictObject({
                      type: v.picklist(
                        values[
                          "TargetParameters.EcsTaskParameters.Overrides.ContainerOverrides[].ResourceRequirements[].type"
                        ],
                      ),
                      value: v.string(),
                    }),
                  ),
                ),
              }),
            ),
          ),
          Cpu: v.optional(v.string()),
          EphemeralStorage: v.optional(
            v.strictObject({
              sizeInGiB: v.pipe(
                v.number(),
                v.integer(),
                v.minValue(21),
                v.maxValue(200),
              ),
            }),
          ),
          ExecutionRoleArn: v.optional(arn),
          InferenceAcceleratorOverrides: v.optional(
            v.array(
              v.strictObject({
                deviceName: v.optional(v.string()),
                deviceType: v.optional(v.string()),
              }),
            ),
          ),
          Memory: v.optional(v.string()),
          TaskRoleArn: v.optional(arn),
        }),
      ),
      /** The tags of each task. */
      Tags: v.optional(
        v.array(v.strictObject({ Key: text(1, 128), Value: text(0, 256) })),
      ),
    }),
  ),
  BatchJobParameters: v.optional(
    v.strictObject({
      JobDefinition: v.string(),
      JobName: v.string(),
      ArrayProperties: v.optional(v.strictObject({ Size: count(2, 10_000) })),
      RetryStrategy: v.optional(v.strictObject({ Attempts: count(1, 10) })),
      ContainerOverrides: v.optional(
        v.strictObject({
          Command: texts,
          /** The state has only a hash of each value. */
          Environment: v.optional(
            v.array(
              v.strictObject({
                Name: v.optional(v.string()),
                Value: v.optional(v.string()),
              }),
            ),
          ),
          InstanceType: v.optional(v.string()),
          ResourceRequirements: v.optional(
            v.array(
              v.strictObject({
                Type: v.picklist(
                  values[
                    "TargetParameters.BatchJobParameters.ContainerOverrides.ResourceRequirements[].Type"
                  ],
                ),
                Value: v.string(),
              }),
            ),
          ),
        }),
      ),
      DependsOn: v.optional(
        v.pipe(
          v.array(
            v.strictObject({
              JobId: v.optional(v.string()),
              Type: v.optional(
                v.picklist(
                  values[
                    "TargetParameters.BatchJobParameters.DependsOn[].Type"
                  ],
                ),
              ),
            }),
          ),
          v.maxLength(20),
        ),
      ),
      Parameters: textMap,
    }),
  ),
  SqsQueueParameters: v.optional(
    v.strictObject({
      /** A FIFO queue needs it. */
      MessageGroupId: optionalText(0, 100),
      /** Only for a FIFO queue. */
      MessageDeduplicationId: optionalText(0, 100),
    }),
  ),
  /** For an API Gateway stage or an API destination. */
  HttpParameters: httpParameters,
  RedshiftDataParameters: v.optional(
    v.strictObject({
      /** Set either this or the DbUser. */
      SecretManagerArn: v.optional(secretArn),
      Database: text(1, 64),
      DbUser: optionalText(1, 128),
      StatementName: optionalText(1, 500),
      WithEvent: v.optional(v.boolean()),
      Sqls: v.pipe(v.array(v.string()), v.minLength(1), v.maxLength(40)),
    }),
  ),
  SageMakerPipelineParameters: v.optional(
    v.strictObject({
      PipelineParameterList: v.optional(
        v.pipe(
          v.array(v.strictObject({ Name: text(1, 256), Value: text(0, 1024) })),
          v.maxLength(200),
        ),
      ),
    }),
  ),
  EventBridgeEventBusParameters: v.optional(
    v.strictObject({
      EndpointId: optionalText(1, 50),
      DetailType: optionalText(1, 128),
      Source: optionalText(1, 256),
      Resources: v.optional(v.pipe(v.array(v.string()), v.maxLength(10))),
      Time: optionalText(1, 256),
    }),
  ),
  CloudWatchLogsParameters: v.optional(
    v.strictObject({
      LogStreamName: optionalText(1, 256),
      /** A JSON path into the event, such as `$.time`. */
      Timestamp: v.optional(v.string()),
    }),
  ),
  TimestreamParameters: v.optional(
    v.strictObject({
      TimeValue: text(1, 256),
      EpochTimeUnit: v.optional(
        v.picklist(
          values["TargetParameters.TimestreamParameters.EpochTimeUnit"],
        ),
      ),
      TimeFieldType: v.optional(
        v.picklist(
          values["TargetParameters.TimestreamParameters.TimeFieldType"],
        ),
      ),
      TimestampFormat: optionalText(1, 256),
      VersionValue: text(1, 256),
      DimensionMappings: v.pipe(
        v.array(
          v.strictObject({
            DimensionValue: text(1, 2048),
            DimensionValueType: v.literal("VARCHAR"),
            DimensionName: text(1, 256),
          }),
        ),
        v.minLength(1),
        v.maxLength(128),
      ),
      SingleMeasureMappings: v.optional(
        v.pipe(
          v.array(
            v.strictObject({
              MeasureValue: text(1, 2048),
              MeasureValueType: measureType,
              MeasureName: text(1, 1024),
            }),
          ),
          v.maxLength(8192),
        ),
      ),
      MultiMeasureMappings: v.optional(
        v.pipe(
          v.array(
            v.strictObject({
              MultiMeasureName: text(1, 256),
              MultiMeasureAttributeMappings: v.pipe(
                v.array(
                  v.strictObject({
                    MeasureValue: text(1, 2048),
                    MeasureValueType: measureType,
                    MultiMeasureAttributeName: text(1, 256),
                  }),
                ),
                v.minLength(1),
                v.maxLength(256),
              ),
            }),
          ),
          v.maxLength(1024),
        ),
      ),
    }),
  ),
});

export const logConfigurationValue = v.pipe(
  v.strictObject({
    /** Which events Pipes logs. `OFF` stops the logs. */
    Level: v.picklist(values["LogConfiguration.Level"]),
    S3LogDestination: v.optional(
      v.strictObject({
        BucketName: text(3, 63),
        /** The ID of the account that owns the bucket. */
        BucketOwner: v.pipe(
          v.string(),
          v.regex(/^\d{12}$/, "Expected an account ID of 12 digits"),
        ),
        /** The only format that Pipes accepts. */
        OutputFormat: v.optional(v.literal("json")),
        Prefix: optionalText(0, 256),
      }),
    ),
    FirehoseLogDestination: v.optional(
      v.strictObject({ DeliveryStreamArn: arn }),
    ),
    CloudwatchLogsLogDestination: v.optional(
      v.strictObject({ LogGroupArn: arn }),
    ),
    /** Adds the content of the events to the logs. It can't be removed. */
    IncludeExecutionData: v.optional(
      v.pipe(
        v.array(v.picklist(values["LogConfiguration.IncludeExecutionData"])),
        v.minLength(1),
      ),
    ),
  }),
  v.check(
    (logs) =>
      logs.Level === "OFF" ||
      Boolean(
        logs.S3LogDestination ??
        logs.FirehoseLogDestination ??
        logs.CloudwatchLogsLogDestination,
      ),
    "Expected a destination for the logs, or the Level OFF",
  ),
);

export type SourceParameters = v.InferOutput<typeof sourceParametersValue>;
export type EnrichmentParameters = v.InferOutput<
  typeof enrichmentParametersValue
>;
export type TargetParameters = v.InferOutput<typeof targetParametersValue>;
export type LogConfiguration = v.InferOutput<typeof logConfigurationValue>;
