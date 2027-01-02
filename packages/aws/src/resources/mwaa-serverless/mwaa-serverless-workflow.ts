import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  isUnknownAfterApply,
} from "@notation/resource";
import { scrubError, valueScrubber } from "@notation/utils";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateWorkflowInput,
  UpdateWorkflowInput,
  GetWorkflowOutput,
} from "@notation/blueprints-aws-mwaa-serverless";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { mwaaServerlessClient } from "src/resources/mwaa-serverless/client";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { replaceTags, tagMap, tagsOfMap } from "src/resources/utils/tags";

const values = (
  await optionalPackage(
    "mwaa-serverless",
    () => import("@notation/blueprints-aws-mwaa-serverless/workflow"),
  )
).values;

export type MWAAServerlessWorkflowKey = {
  WorkflowArn: string;
};

export type MWAAServerlessWorkflowCreateParams = {
  Name: string;
  DefinitionS3Location: v.InferOutput<
    (typeof mwaaServerlessWorkflowItems)["DefinitionS3Location"]["value"]
  >;
  Code?: v.InferOutput<(typeof mwaaServerlessWorkflowItems)["Code"]["value"]>;
  RoleArn: string;
  Description?: string;
  EncryptionConfiguration?: v.InferOutput<
    (typeof mwaaServerlessWorkflowItems)["EncryptionConfiguration"]["value"]
  >;
  LoggingConfiguration?: v.InferOutput<
    (typeof mwaaServerlessWorkflowItems)["LoggingConfiguration"]["value"]
  >;
  EngineVersion?: number;
  NetworkConfiguration?: v.InferOutput<
    (typeof mwaaServerlessWorkflowItems)["NetworkConfiguration"]["value"]
  >;
  Tags?: Record<string, string>;
  TriggerMode?: string;
  OnBehalfOf?: (typeof values)["OnBehalfOf"][number];
};

export type MWAAServerlessWorkflowUpdateParams = {
  DefinitionS3Location: v.InferOutput<
    (typeof mwaaServerlessWorkflowItems)["DefinitionS3Location"]["value"]
  >;
  Code?: v.InferOutput<(typeof mwaaServerlessWorkflowItems)["Code"]["value"]>;
  RoleArn: string;
  Description?: string;
  LoggingConfiguration?: v.InferOutput<
    (typeof mwaaServerlessWorkflowItems)["LoggingConfiguration"]["value"]
  >;
  EngineVersion?: number;
  NetworkConfiguration?: v.InferOutput<
    (typeof mwaaServerlessWorkflowItems)["NetworkConfiguration"]["value"]
  >;
  Tags?: Record<string, string>;
  TriggerMode?: string;
  OnBehalfOf?: (typeof values)["OnBehalfOf"][number];
};

export type MWAAServerlessWorkflowReadResult = {};

export type MWAAServerlessWorkflowSchema = {
  Key: MWAAServerlessWorkflowKey;
  CreateParams: MWAAServerlessWorkflowCreateParams;
  UpdateParams: MWAAServerlessWorkflowUpdateParams;
  ReadResult: MWAAServerlessWorkflowReadResult;
};

const mwaaServerlessWorkflow = resource<MWAAServerlessWorkflowSchema>({
  type: "aws/mwaa-serverless/MWAAServerlessWorkflow",
  provider: "@notation/aws/resources/mwaa-serverless",
  deletes: "versions and run history",
  untested: true,
});

const mwaaServerlessWorkflowItems = {
  /** The Amazon Resource Name (ARN) of the newly created workflow. */
  WorkflowArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The name of the workflow.
   *
   * Constraint: 1 to 255 characters, matching ^[a-zA-Z0-9]+[a-zA-Z0-9\.\-_]*$
   */
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The Amazon S3 location where the workflow definition file is stored. */
  DefinitionS3Location: {
    propertyType: "param",
    presence: "required",
    value: v.object({
      /** The name of the Amazon S3 bucket that contains the workflow definition file. */
      Bucket: v.string(),
      /** The key (name) of the workflow definition file within the S3 bucket. */
      ObjectKey: v.string(),
      /** Optional. */
      VersionId: v.optional(v.string()),
    }),
  },
  /** The location of code artifacts in Amazon S3 for the workflow. */
  Code: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({
      /** The Amazon S3 location of the code artifacts that your workflow tasks use during execution. */
      S3Location: v.object({
        /**
         * The name of the Amazon S3 bucket.
         *
         * Constraint: 3 to 63 characters
         */
        Bucket: v.string(),
        /**
         * The key of the code artifact within the Amazon S3 bucket.
         *
         * Constraint: 1 to 1024 characters
         */
        ObjectKey: v.string(),
        /**
         * Specifies the version ID of the object in Amazon S3.
         *
         * Constraint: 1 to 1024 characters
         */
        VersionId: v.optional(v.string()),
      }),
    }),
  },
  /**
   * The Amazon Resource Name (ARN) of the IAM role that Amazon Managed Workflows for Apache Airflow Serverless assumes when executing the workflow.
   *
   * Constraint: 1 to 2048 characters, matching ^arn:aws(?:-(?:cn|us-gov|iso|iso-b|iso-e|iso-f))?:iam::[0-9]{12}:role(/[a-zA-Z0-9+=,.@_\-]{1,512})*?/[a-zA-Z0-9+=,.@_\-]{1,64}$
   */
  RoleArn: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /**
   * An optional description of the workflow that you can use to provide additional context about the workflow's purpose and functionality.
   *
   * Constraint: 1 to 1024 characters, matching ^.+$
   */
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** The configuration for encrypting workflow data at rest and in transit. */
  EncryptionConfiguration: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.variant("Type", [
      v.object({
        /** The type of encryption to use. */
        Type: v.literal("AWS_MANAGED_KEY"),
        /** The ID or ARN of the Amazon Web Services KMS key to use for encryption. */
        KmsKeyId: v.optional(v.string()),
      }),
      v.object({
        /** The type of encryption to use. */
        Type: v.literal("CUSTOMER_MANAGED_KEY"),
        /** The ID or ARN of the Amazon Web Services KMS key to use for encryption. */
        KmsKeyId: v.string(),
      }),
    ]),
  },
  /** The configuration for workflow logging. */
  LoggingConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      /** The name of the CloudWatch log group where workflow execution logs are stored. */
      LogGroupName: v.string(),
    }),
  },
  /** The version of the Amazon Managed Workflows for Apache Airflow Serverless engine that you want to use for this workflow. */
  EngineVersion: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer()),
  },
  /** Network configuration for the workflow execution environment, including VPC security groups and subnets for secure network access. */
  NetworkConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      /**
       * A list of VPC security group IDs to associate with the workflow execution environment.
       *
       * Constraint: each entry 1 to 255 characters, each entry matching ^sg-[a-z0-9]*$
       */
      SecurityGroupIds: v.optional(v.array(v.string())),
      /**
       * A list of VPC subnet IDs where the workflow execution environment is deployed.
       *
       * Constraint: each entry 1 to 255 characters, each entry matching ^subnet-[a-z0-9]*$
       */
      SubnetIds: v.optional(v.array(v.string())),
    }),
  },
  /**
   * A map of tags to assign to the workflow resource.
   *
   * Constraint: Up to 50 user-created tags, keys 1 to 128 characters, values 0 to 256 characters
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /**
   * The trigger mode for the workflow execution.
   *
   * Constraint: 1 to 255 characters, matching ^.*$
   */
  TriggerMode: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** Specifies whether scheduled runs of the workflow carry your identity context in addition to the execution role. */
  OnBehalfOf: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.OnBehalfOf),
  },
} as const;

const createRequest = (
  params: MWAAServerlessWorkflowCreateParams,
): CreateWorkflowInput => ({
  Name: params.Name,
  DefinitionS3Location: params.DefinitionS3Location,
  Code: params.Code,
  RoleArn: params.RoleArn,
  Description: params.Description,
  EncryptionConfiguration: params.EncryptionConfiguration,
  LoggingConfiguration: params.LoggingConfiguration,
  EngineVersion: params.EngineVersion,
  NetworkConfiguration: params.NetworkConfiguration,
  TriggerMode: params.TriggerMode,
  OnBehalfOf: params.OnBehalfOf,
  Tags: tagMap(params.Tags),
});

const updateRequest = (
  key: MWAAServerlessWorkflowKey,
  params: MWAAServerlessWorkflowUpdateParams,
  current: GetWorkflowOutput,
): UpdateWorkflowInput => ({
  WorkflowArn: key.WorkflowArn,
  // An update makes a new version from the request, and might lose a setting
  // that the request leaves out. Send back what someone else has set.
  DefinitionS3Location: params.DefinitionS3Location,
  Code:
    params.Code ??
    (current.Code?.S3Location && { S3Location: current.Code.S3Location }),
  RoleArn: params.RoleArn,
  Description: params.Description ?? current.Description,
  LoggingConfiguration:
    params.LoggingConfiguration ?? current.LoggingConfiguration,
  EngineVersion: params.EngineVersion ?? current.EngineVersion,
  NetworkConfiguration:
    params.NetworkConfiguration ?? current.NetworkConfiguration,
  TriggerMode: params.TriggerMode ?? current.TriggerMode,
  OnBehalfOf: params.OnBehalfOf,
  // AWS removes the variables if an update leaves them out. They aren't in the
  // config, so only someone else can have set them.
  Environment: current.Environment,
});

const keyRequest = (key: MWAAServerlessWorkflowKey) => ({
  WorkflowArn: key.WorkflowArn,
});

const readParams = (output: NonNullable<GetWorkflowOutput>) => ({
  DefinitionS3Location: output.DefinitionS3Location,
  Code: output.Code,
  RoleArn: output.RoleArn,
  Description: output.Description,
  LoggingConfiguration: output.LoggingConfiguration,
  EngineVersion: output.EngineVersion,
  NetworkConfiguration: output.NetworkConfiguration,
  TriggerMode: output.TriggerMode,
});

const readOutput = async (key: MWAAServerlessWorkflowKey) => {
  let output: GetWorkflowOutput | undefined;
  const mwaaServerless = mwaaServerlessClient();
  try {
    output = await mwaaServerless.getWorkflow(keyRequest(key));
  } catch (error) {
    const known = matchError(error, mwaaServerless.getWorkflow);
    if (known?.kind !== "not found") {
      throw mapToStandardError(error, { known });
    }
  }
  if (!output) {
    throw new ResourceNotFoundError("MWAAServerlessWorkflow was not found");
  }
  return output;
};

const readTags = async (target: string) => {
  const mwaaServerless = mwaaServerlessClient();
  try {
    return await mwaaServerless
      .listTagsForResource({ ResourceArn: target })
      .then((output) => tagsOfMap(output.Tags));
  } catch (error) {
    const known = matchError(error, mwaaServerless.listTagsForResource);
    throw mapToStandardError(error, { known });
  }
};

/**
 * Untested. Replacement is disabled. A versioned Apache Airflow workflow
 * defined in YAML and run on demand or on a schedule.
 *
 * Follows the blueprint `aws/mwaa-serverless/workflow` at version 1.0.0.
 */
export const MWAAServerlessWorkflow = mwaaServerlessWorkflow
  .defineSchema(mwaaServerlessWorkflowItems)
  .defineOperations({
    create: async (params) => {
      const mwaaServerless = mwaaServerlessClient();
      try {
        const output = await mwaaServerless.createWorkflow(
          createRequest(params),
        );
        if (
          output == null ||
          output.WorkflowArn == null ||
          output.WorkflowArn === ""
        ) {
          throw new Error(
            "Create did not return WorkflowArn. Check the provider before retrying.",
          );
        }
        return { WorkflowArn: output.WorkflowArn };
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key, context) => {
      const output = await readOutput(key);
      checkState(
        "MWAAServerlessWorkflow",
        output.WorkflowStatus,
        { changing: ["DELETING"], failed: [] },
        context,
      );
      return {
        ...key,
        ...readParams(output),
        Tags: await readTags(key.WorkflowArn),
      };
    },

    update: async (key, patch, params) => {
      if ("Code" in patch && params.Code === undefined)
        throw new Error(
          "AWS doesn't document how an update removes the code. Set another value instead.",
        );
      if ("Description" in patch && params.Description === undefined)
        throw new Error(
          "AWS doesn't document how an update removes the description. Set another value instead.",
        );
      if (
        "LoggingConfiguration" in patch &&
        params.LoggingConfiguration === undefined
      )
        throw new Error(
          "AWS doesn't document how an update removes the log group. Set another value instead.",
        );
      if ("EngineVersion" in patch && params.EngineVersion === undefined)
        throw new Error(
          "AWS doesn't document how an update removes the engine version. Set another value instead.",
        );
      if (
        "NetworkConfiguration" in patch &&
        params.NetworkConfiguration === undefined
      )
        throw new Error(
          "AWS doesn't document how an update removes the network. Set another value instead.",
        );
      if ("TriggerMode" in patch && params.TriggerMode === undefined)
        throw new Error(
          "AWS doesn't document how an update removes the trigger mode. Set another value instead.",
        );
      if ("OnBehalfOf" in patch && params.OnBehalfOf === undefined)
        throw new Error("Set it to EXECUTION_ROLE instead.");
      const mwaaServerless = mwaaServerlessClient();
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        const current = await readOutput(key);
        try {
          await mwaaServerless.updateWorkflow(
            updateRequest(key, params, current),
          );
        } catch (error) {
          // AWS can quote a variable of the request, and it can be a secret.
          const values = Object.values(current.Environment?.Variables ?? {});
          throw scrubError(mapToStandardError(error), valueScrubber(values));
        }
      }
      if (!("Tags" in patch)) return;
      const target = key.WorkflowArn;
      const current = await readTags(target);
      try {
        await replaceTags(current, params.Tags ?? {}, {
          untag: (keys) =>
            mwaaServerless.untagResource({
              ResourceArn: target,
              TagKeys: keys,
            }),
          tag: (tags) =>
            mwaaServerless.tagResource({ ResourceArn: target, Tags: tags }),
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async (key, _state, context) =>
      keepContext(context, async () => {
        if (context?.deleting) {
          const output = await readOutput(key).catch((error) => {
            if (ResourceNotFoundError.is(error)) return undefined;
            throw error;
          });
          if (!output) return;
          throw waiting(
            "the service to delete MWAAServerlessWorkflow",
            context,
          );
        }
        const mwaaServerless = mwaaServerlessClient();
        try {
          await mwaaServerless.deleteWorkflow(keyRequest(key));
        } catch (error) {
          const known = matchError(error, mwaaServerless.deleteWorkflow);
          if (known?.kind === "not found") return;
          throw mapToStandardError(error, { known });
        }
        throw waiting("the service to delete MWAAServerlessWorkflow", context, {
          deleting: true,
        });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace)
        return "Replacing this MWAAServerlessWorkflow would delete its versions and run history.";
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      if (previous.Code !== undefined && desired.Code === undefined)
        return "AWS doesn't document how an update removes the code. Set another value instead.";
      if (
        previous.Description !== undefined &&
        desired.Description === undefined
      )
        return "AWS doesn't document how an update removes the description. Set another value instead.";
      if (
        previous.LoggingConfiguration !== undefined &&
        desired.LoggingConfiguration === undefined
      )
        return "AWS doesn't document how an update removes the log group. Set another value instead.";
      if (
        previous.EngineVersion !== undefined &&
        desired.EngineVersion === undefined
      )
        return "AWS doesn't document how an update removes the engine version. Set another value instead.";
      if (
        previous.NetworkConfiguration !== undefined &&
        desired.NetworkConfiguration === undefined
      )
        return "AWS doesn't document how an update removes the network. Set another value instead.";
      if (
        previous.TriggerMode !== undefined &&
        desired.TriggerMode === undefined
      )
        return "AWS doesn't document how an update removes the trigger mode. Set another value instead.";
      if (previous.OnBehalfOf !== undefined && desired.OnBehalfOf === undefined)
        return "Set it to EXECUTION_ROLE instead.";
      return undefined;
    },
  });

export type MWAAServerlessWorkflowInstance = InstanceType<
  typeof MWAAServerlessWorkflow
>;
