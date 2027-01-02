// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList, type Tags } from "src/resources/utils/tags";
import { sageMakerClient } from "./client";
import { findEndpointConfig } from "./endpoint-config";
import {
  createNew,
  deleteNow,
  fixedParam,
  readTags,
  resourceName,
  tagsParam,
  text,
  whole,
  writeTags,
} from "./shared";

const values = (
  await optionalPackage(
    "sagemaker",
    () => import("@notation/blueprints-aws-sagemaker/endpoint-config"),
  )
).values;

const maybe = <const S extends v.GenericSchema>(schema: S) =>
  v.optional(schema);
const count = whole(0);
const flag = v.optional(v.boolean());
const instanceType = v.picklist(values["ProductionVariants[].InstanceType"]);

/** A model, and the instances or the serverless capacity that run it. */
const variant = v.strictObject({
  VariantName: resourceName,
  ModelName: maybe(text),
  InitialInstanceCount: maybe(count),
  InstanceType: maybe(instanceType),
  InstancePools: maybe(
    v.array(
      v.strictObject({
        InstanceType: v.picklist(
          values["ProductionVariants[].InstancePools[].InstanceType"],
        ),
        ModelNameOverride: maybe(text),
        Priority: count,
      }),
    ),
  ),
  VariantInstanceProvisionTimeoutInSeconds: maybe(count),
  InitialVariantWeight: maybe(v.pipe(v.number(), v.minValue(0))),
  CoreDumpConfig: maybe(
    v.strictObject({ DestinationS3Uri: text, KmsKeyId: maybe(text) }),
  ),
  ServerlessConfig: maybe(
    v.strictObject({
      MemorySizeInMB: count,
      MaxConcurrency: count,
      ProvisionedConcurrency: maybe(count),
    }),
  ),
  VolumeSizeInGB: maybe(count),
  ModelDataDownloadTimeoutInSeconds: maybe(count),
  ContainerStartupHealthCheckTimeoutInSeconds: maybe(count),
  EnableSSMAccess: flag,
  ManagedInstanceScaling: maybe(
    v.strictObject({
      Status: maybe(
        v.picklist(
          values["ProductionVariants[].ManagedInstanceScaling.Status"],
        ),
      ),
      MinInstanceCount: maybe(count),
      MaxInstanceCount: maybe(count),
      ScaleInPolicy: maybe(
        v.strictObject({
          Strategy: v.picklist(
            values[
              "ProductionVariants[].ManagedInstanceScaling.ScaleInPolicy.Strategy"
            ],
          ),
          MaximumStepSize: maybe(count),
          CooldownInMinutes: maybe(count),
        }),
      ),
    }),
  ),
  RoutingConfig: maybe(
    v.strictObject({
      RoutingStrategy: v.picklist(
        values["ProductionVariants[].RoutingConfig.RoutingStrategy"],
      ),
      PrefixAwareRoutingConfig: maybe(
        v.strictObject({
          PrefixLength: maybe(count),
          ConcurrencyThreshold: maybe(count),
        }),
      ),
    }),
  ),
  InferenceAmiVersion: maybe(
    v.picklist(values["ProductionVariants[].InferenceAmiVersion"]),
  ),
  CapacityReservationConfig: maybe(
    v.strictObject({
      CapacityReservationPreference: maybe(
        v.picklist(
          values[
            "ProductionVariants[].CapacityReservationConfig.CapacityReservationPreference"
          ],
        ),
      ),
      MlReservationArn: maybe(text),
    }),
  ),
  AcceleratorPartitionLayouts: maybe(
    v.array(
      v.strictObject({ AcceleratorPartitionTypes: maybe(v.array(text)) }),
    ),
  ),
});

const CLARIFY = "ExplainerConfig.ClarifyExplainerConfig";

const settings = {
  ProductionVariants: v.pipe(v.array(variant), v.minLength(1)),
  ShadowProductionVariants: v.array(variant),
  DataCaptureConfig: v.strictObject({
    EnableCapture: flag,
    InitialSamplingPercentage: whole(0, 100),
    DestinationS3Uri: text,
    KmsKeyId: maybe(text),
    CaptureOptions: v.pipe(
      v.array(
        v.strictObject({
          CaptureMode: v.picklist(
            values["DataCaptureConfig.CaptureOptions[].CaptureMode"],
          ),
        }),
      ),
      v.minLength(1),
    ),
    CaptureContentTypeHeader: maybe(
      v.strictObject({
        CsvContentTypes: maybe(v.array(text)),
        JsonContentTypes: maybe(v.array(text)),
      }),
    ),
  }),
  AsyncInferenceConfig: v.strictObject({
    ClientConfig: maybe(
      v.strictObject({ MaxConcurrentInvocationsPerInstance: maybe(count) }),
    ),
    OutputConfig: v.strictObject({
      KmsKeyId: maybe(text),
      S3OutputPath: maybe(text),
      S3FailurePath: maybe(text),
      NotificationConfig: maybe(
        v.strictObject({
          SuccessTopic: maybe(text),
          ErrorTopic: maybe(text),
          IncludeInferenceResponseIn: maybe(
            v.array(
              v.picklist(
                values[
                  "AsyncInferenceConfig.OutputConfig.NotificationConfig.IncludeInferenceResponseIn"
                ],
              ),
            ),
          ),
        }),
      ),
    }),
  }),
  ExplainerConfig: v.strictObject({
    ClarifyExplainerConfig: maybe(
      v.strictObject({
        EnableExplanations: maybe(text),
        InferenceConfig: maybe(
          v.strictObject({
            FeaturesAttribute: maybe(text),
            ContentTemplate: maybe(text),
            MaxRecordCount: maybe(count),
            MaxPayloadInMB: maybe(count),
            ProbabilityIndex: maybe(count),
            LabelIndex: maybe(count),
            ProbabilityAttribute: maybe(text),
            LabelAttribute: maybe(text),
            LabelHeaders: maybe(v.array(text)),
            FeatureHeaders: maybe(v.array(text)),
            FeatureTypes: maybe(
              v.array(
                v.picklist(values[`${CLARIFY}.InferenceConfig.FeatureTypes`]),
              ),
            ),
          }),
        ),
        ShapConfig: v.strictObject({
          ShapBaselineConfig: v.strictObject({
            MimeType: maybe(text),
            ShapBaseline: maybe(text),
            ShapBaselineUri: maybe(text),
          }),
          NumberOfSamples: maybe(count),
          UseLogit: flag,
          Seed: maybe(v.pipe(v.number(), v.integer())),
          TextConfig: maybe(
            v.strictObject({
              Language: v.picklist(
                values[`${CLARIFY}.ShapConfig.TextConfig.Language`],
              ),
              Granularity: v.picklist(
                values[`${CLARIFY}.ShapConfig.TextConfig.Granularity`],
              ),
            }),
          ),
        }),
      }),
    ),
  }),
  VpcConfig: v.strictObject({
    SecurityGroupIds: v.pipe(v.array(text), v.minLength(1)),
    Subnets: v.pipe(v.array(text), v.minLength(1)),
  }),
  MetricsConfig: v.strictObject({
    EnableEnhancedMetrics: flag,
    EnableDetailedObservability: flag,
    MetricPublishFrequencyInSeconds: maybe(count),
  }),
  TracingConfig: v.strictObject({
    EnableTracing: v.boolean(),
    InitialSamplingPercentage: whole(0, 100),
    LargePayloadDeliveryS3Uri: maybe(text),
    KmsKeyId: maybe(text),
  }),
  CrossRegionTrafficConfig: v.strictObject({
    MaxInvocationsPerSecondPerInstance: count,
    MaxCrossRegionPercentPerEndpoint: whole(0, 100),
  }),
};

type Settings = {
  [Name in keyof typeof settings]: v.InferOutput<(typeof settings)[Name]>;
};

export type SageMakerEndpointConfigKey = { EndpointConfigName: string };

export type SageMakerEndpointConfigCreateParams = SageMakerEndpointConfigKey &
  Pick<Settings, "ProductionVariants"> &
  Partial<Omit<Settings, "ProductionVariants">> & {
    KmsKeyId?: string;
    ExecutionRoleArn?: string;
    EnableNetworkIsolation?: boolean;
    Tags?: Tags;
  };

export type SageMakerEndpointConfigSchema = {
  Key: SageMakerEndpointConfigKey;
  CreateParams: SageMakerEndpointConfigCreateParams;
  UpdateParams: { Tags?: Tags };
  ReadResult: { EndpointConfigArn?: string };
};

const refuseChange = (name: string) => () =>
  `An endpoint configuration can't change, so deploy can't change ${name}. Declare another configuration with its own ID and name, and refer to it in the endpoint. You can remove this one in the same deploy, because deploy deletes it after it has updated the endpoint.`;

const fixed = <const Value extends v.GenericSchema>(
  name: string,
  value: Value,
) =>
  ({
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value,
    rejectReplace: refuseChange(name),
  }) as const;

/**
 * Untested. Replacement is disabled. The models and the instances of an
 * endpoint. Nothing but the tags can change, so an endpoint moves to another
 * configuration instead. Create fails when one with the name exists.
 *
 * Follows the blueprint `aws/sagemaker/endpoint-config` at version 1.0.0.
 */
export const SageMakerEndpointConfig = resource<SageMakerEndpointConfigSchema>({
  type: "aws/sagemaker/SageMakerEndpointConfig",
  provider: "@notation/aws/resources/sagemaker",
  deletes: false,
  requireCreateResult: true,
  untested: true,
})
  .defineSchema({
    EndpointConfigName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: resourceName,
      rejectReplace: fixedParam(
        "an endpoint configuration",
        "EndpointConfigName",
      ),
    },
    /** The models that answer requests, each with its share of them. */
    ProductionVariants: {
      ...fixed("ProductionVariants", settings.ProductionVariants),
      presence: "required",
    },
    /** The models that get a copy of the requests, without answering them. */
    ShadowProductionVariants: fixed(
      "ShadowProductionVariants",
      settings.ShadowProductionVariants,
    ),
    /** Stores requests and answers in S3. They can contain personal data. */
    DataCaptureConfig: fixed("DataCaptureConfig", settings.DataCaptureConfig),
    AsyncInferenceConfig: fixed(
      "AsyncInferenceConfig",
      settings.AsyncInferenceConfig,
    ),
    ExplainerConfig: fixed("ExplainerConfig", settings.ExplainerConfig),
    /** The key that encrypts the storage volumes of the instances. */
    KmsKeyId: fixed("KmsKeyId", text),
    ExecutionRoleArn: fixed("ExecutionRoleArn", text),
    VpcConfig: fixed("VpcConfig", settings.VpcConfig),
    EnableNetworkIsolation: fixed("EnableNetworkIsolation", v.boolean()),
    MetricsConfig: fixed("MetricsConfig", settings.MetricsConfig),
    TracingConfig: fixed("TracingConfig", settings.TracingConfig),
    CrossRegionTrafficConfig: fixed(
      "CrossRegionTrafficConfig",
      settings.CrossRegionTrafficConfig,
    ),
    Tags: tagsParam,
    EndpointConfigArn: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async (params) => {
      const { Tags, ...request } = params;
      await createNew(
        nameOf(params),
        () => findEndpointConfig(params.EndpointConfigName),
        () =>
          sageMakerClient().createEndpointConfig({
            ...request,
            Tags: tagList(Tags, "Key", "Value"),
          }),
      );
    },

    // The params that can't change are left out.
    read: async (key) => {
      const live = await read(key);
      return {
        EndpointConfigName: key.EndpointConfigName,
        Tags: await readTags(live.EndpointConfigArn),
        EndpointConfigArn: live.EndpointConfigArn,
      };
    },

    update: async (key, patch, params) => {
      if (!("Tags" in patch)) return;
      await writeTags((await read(key)).EndpointConfigArn, params.Tags);
    },

    delete: (key) =>
      deleteNow(
        nameOf(key),
        () => findEndpointConfig(key.EndpointConfigName),
        () =>
          sageMakerClient().deleteEndpointConfig({
            EndpointConfigName: key.EndpointConfigName,
          }),
      ),
  });

export type SageMakerEndpointConfigInstance = InstanceType<
  typeof SageMakerEndpointConfig
>;

const nameOf = (key: SageMakerEndpointConfigKey) =>
  `the endpoint configuration ${key.EndpointConfigName}`;

async function read(key: SageMakerEndpointConfigKey) {
  const live = await findEndpointConfig(key.EndpointConfigName);
  if (!live) {
    throw new ResourceNotFoundError("SageMakerEndpointConfig was not found");
  }
  return live;
}
