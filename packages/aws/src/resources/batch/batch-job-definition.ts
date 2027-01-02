// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { RegisterJobDefinitionInput } from "@notation/blueprints-aws-batch";
import { batchClient } from "src/resources/batch/client";
import {
  consumableResourceProperties,
  containerProperties,
  ecsProperties,
  eksProperties,
  jobDefinitionTypes,
  nodeProperties,
  platformCapabilities,
  retryStrategy,
  timeout,
} from "src/resources/batch/job-definition-schema";
import {
  batchTagsValue,
  nameValue,
  setTags,
  wholeNumber,
} from "src/resources/batch/shared";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { tagMap, tagsOfMap, type Tags } from "src/resources/utils/tags";

export type BatchJobDefinitionUpdateParams = { Tags?: Tags };

export type BatchJobDefinitionCreateParams = BatchJobDefinitionUpdateParams & {
  JobDefinitionName: string;
  Type: (typeof jobDefinitionTypes)[number];
  Parameters?: Record<string, string>;
  SchedulingPriority?: number;
  ContainerProperties?: v.InferOutput<typeof containerProperties>;
  EcsProperties?: v.InferOutput<typeof ecsProperties>;
  EksProperties?: v.InferOutput<typeof eksProperties>;
  NodeProperties?: v.InferOutput<typeof nodeProperties>;
  ConsumableResourceProperties?: v.InferOutput<
    typeof consumableResourceProperties
  >;
  RetryStrategy?: v.InferOutput<typeof retryStrategy>;
  Timeout?: v.InferOutput<typeof timeout>;
  PlatformCapabilities?: (typeof platformCapabilities)[number][];
  PropagateTags?: boolean;
};

export type BatchJobDefinitionSchema = {
  Key: { JobDefinitionArn: string };
  CreateParams: BatchJobDefinitionCreateParams;
  UpdateParams: BatchJobDefinitionUpdateParams;
  ReadResult: { Revision: number };
};

const batchJobDefinition = resource<BatchJobDefinitionSchema>({
  type: "aws/batch/BatchJobDefinition",
  provider: "@notation/aws/resources/batch",
  // Jobs that were submitted with the revision keep running.
  deletes: false,
  // Batch makes a new revision for each create, so both can exist. The name
  // then always has a revision that accepts jobs.
  replaceCreatesFirst: true,
});

const fixed = {
  propertyType: "param",
  presence: "optional",
  immutable: true,
} as const;

const batchJobDefinitionSchema = batchJobDefinition.defineSchema({
  /** The ARN of this revision. It ends in the revision number. */
  JobDefinitionArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Revision: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.number(),
  },
  JobDefinitionName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: nameValue,
  },
  Type: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(jobDefinitionTypes),
  },
  /** Defaults for the placeholders in the command. */
  Parameters: { ...fixed, value: v.record(v.string(), v.string()) },
  /** The priority within a share of a queue that has a fair-share policy. */
  SchedulingPriority: { ...fixed, value: wholeNumber(0, 9999) },
  /** The container of a job on EC2 or Fargate. */
  ContainerProperties: { ...fixed, value: containerProperties },
  /** The containers of a job on EC2, Fargate or ECS Managed Instances. */
  EcsProperties: { ...fixed, value: ecsProperties },
  /** The pod of a job on EKS. */
  EksProperties: { ...fixed, value: eksProperties },
  /** The nodes of a `multinode` job. */
  NodeProperties: { ...fixed, value: nodeProperties },
  ConsumableResourceProperties: {
    ...fixed,
    value: consumableResourceProperties,
  },
  RetryStrategy: { ...fixed, value: retryStrategy },
  Timeout: { ...fixed, value: timeout },
  PlatformCapabilities: {
    ...fixed,
    value: v.array(v.picklist(platformCapabilities)),
  },
  /** Whether the ECS task of a job gets the tags. */
  PropagateTags: { ...fixed, value: v.boolean() },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: batchTagsValue,
    default: {},
  },
} as const);

/**
 * One revision of a job definition. Batch can't change a revision, so a change
 * registers a new one first and then deregisters the old one. Another revision
 * with the same name stays as it is.
 *
 * Follows the blueprint `aws/batch/job-definition` at version 1.0.0.
 */
export const BatchJobDefinition = batchJobDefinitionSchema.defineOperations({
  create: async (params) => {
    try {
      const { jobDefinitionArn } = await batchClient().registerJobDefinition({
        jobDefinitionName: params.JobDefinitionName,
        type: params.Type,
        parameters: params.Parameters,
        schedulingPriority: params.SchedulingPriority,
        containerProperties: params.ContainerProperties,
        ecsProperties: params.EcsProperties,
        eksProperties: params.EksProperties,
        nodeProperties: params.NodeProperties,
        consumableResourceProperties: params.ConsumableResourceProperties,
        retryStrategy: params.RetryStrategy,
        timeout: params.Timeout,
        platformCapabilities: params.PlatformCapabilities,
        propagateTags: params.PropagateTags,
        tags: tagMap(params.Tags),
      } satisfies RegisterJobDefinitionInput);
      if (!jobDefinitionArn) {
        throw new Error(
          `AWS Batch returned no ARN for ${params.JobDefinitionName}. Check its revisions in AWS before you deploy again.`,
        );
      }
      return { JobDefinitionArn: jobDefinitionArn };
    } catch (error) {
      throw mapToStandardCreateError(error);
    }
  },

  // Nothing can change a revision, so only its tags are read.
  read: async (key) => {
    const { revision, tags } = await describe(key.JobDefinitionArn);
    return { ...key, Revision: revision, Tags: tagsOfMap(tags) };
  },

  update: async (key, _patch, params) => {
    const { tags } = await describe(key.JobDefinitionArn);
    await setTags(key.JobDefinitionArn, tags, params.Tags);
  },

  // It also succeeds for a revision that is already inactive.
  delete: async (key) => {
    try {
      await batchClient().deregisterJobDefinition({
        jobDefinition: key.JobDefinitionArn,
      });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },
});

export type BatchJobDefinitionInstance = InstanceType<
  typeof BatchJobDefinition
>;

/** Reads a revision, and counts one that was deregistered as missing. */
async function describe(arn: string) {
  let found;
  try {
    found = await batchClient().describeJobDefinitions({
      jobDefinitions: [arn],
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
  const entry = found.jobDefinitions?.[0];
  if (!entry || entry.status === "INACTIVE") {
    throw new ResourceNotFoundError("The job definition was not found");
  }
  return entry;
}
