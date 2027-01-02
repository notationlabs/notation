// Checking level: standard
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import type {
  CreateJobQueueInput,
  UpdateJobQueueInput,
} from "@notation/blueprints-aws-batch";
import { BatchComputeEnvironment } from "src/resources/batch/batch-compute-environment";
import { batchClient } from "src/resources/batch/client";
import {
  batchTagsValue,
  checkStatus,
  createError,
  deleteDisabled,
  nameValue,
  setTags,
  text,
  unlessMissing,
  wholeNumber,
} from "src/resources/batch/shared";
import { inConfigOrder } from "src/resources/utils/config-order";
import { mapToStandardError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagMap, tagsOfMap, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";

const values = (
  await optionalPackage(
    "batch",
    () => import("@notation/blueprints-aws-batch/job-queue"),
  )
).values;

const computeEnvironmentOrder = v.array(
  v.strictObject({
    order: wholeNumber(0),
    // Batch returns the ARN, so a name would differ on each deploy.
    computeEnvironment: v.pipe(
      v.string(),
      v.regex(/^arn:/, "Expected the ARN of a compute environment"),
    ),
  }),
);

const serviceEnvironmentOrder = v.array(
  v.strictObject({
    order: wholeNumber(0),
    serviceEnvironment: v.pipe(
      v.string(),
      v.regex(/^arn:/, "Expected the ARN of a service environment"),
    ),
  }),
);

const jobStateTimeLimitActions = v.array(
  v.strictObject({
    reason: text,
    state: v.picklist(values["jobStateTimeLimitActions[].state"]),
    maxTimeSeconds: wholeNumber(600, 86400),
    action: v.picklist(values["jobStateTimeLimitActions[].action"]),
  }),
);

export type BatchJobQueueUpdateParams = {
  Priority: number;
  State?: (typeof values)["state"][number];
  SchedulingPolicyArn?: string;
  ComputeEnvironmentOrder?: v.InferOutput<typeof computeEnvironmentOrder>;
  ServiceEnvironmentOrder?: v.InferOutput<typeof serviceEnvironmentOrder>;
  JobStateTimeLimitActions?: v.InferOutput<typeof jobStateTimeLimitActions>;
  Tags?: Tags;
};

export type BatchJobQueueCreateParams = BatchJobQueueUpdateParams & {
  JobQueueName: string;
  JobQueueType?: (typeof values)["jobQueueType"][number];
};

export type BatchJobQueueSchema = {
  Key: { JobQueueArn: string };
  CreateParams: BatchJobQueueCreateParams;
  UpdateParams: BatchJobQueueUpdateParams;
  ReadResult: {};
};

const batchJobQueue = resource<BatchJobQueueSchema>({
  type: "aws/batch/BatchJobQueue",
  provider: "@notation/aws/resources/batch",
  deletes: "jobs in the queue",
  // Batch refuses to delete an environment that a queue uses.
  blocksDeleteOf: [BatchComputeEnvironment.type],
});

const batchJobQueueSchema = batchJobQueue.defineSchema({
  JobQueueArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  JobQueueName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: nameValue,
  },
  /** Batch derives the type from the environments if it is left out. */
  JobQueueType: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.jobQueueType),
  },
  /** Queues that share an environment start their jobs by the highest priority. */
  Priority: {
    propertyType: "param",
    presence: "required",
    value: wholeNumber(0),
  },
  /** With `DISABLED`, the queue takes no new jobs, and finishes those it has. */
  State: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.state),
    default: "ENABLED",
  },
  /** A fair-share policy. Without one, jobs start in the order of arrival. */
  SchedulingPolicyArn: {
    propertyType: "param",
    presence: "optional",
    value: text,
  },
  ComputeEnvironmentOrder: {
    propertyType: "param",
    presence: "optional",
    value: computeEnvironmentOrder,
    default: [],
  },
  ServiceEnvironmentOrder: {
    propertyType: "param",
    presence: "optional",
    value: serviceEnvironmentOrder,
    default: [],
  },
  /** What Batch does with a job that waits too long at the head of the queue. */
  JobStateTimeLimitActions: {
    propertyType: "param",
    presence: "optional",
    value: jobStateTimeLimitActions,
    default: [],
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: batchTagsValue,
    default: {},
  },
} as const);

/**
 * A queue that holds jobs until AWS Batch starts them. Create fails when the
 * name is taken. Delete disables the queue, ends its jobs, and waits until it
 * is gone, which takes about a minute.
 *
 * Follows the blueprint `aws/batch/job-queue` at version 1.0.0.
 */
export const BatchJobQueue = batchJobQueueSchema.defineOperations({
  create: async (params) => {
    const name = params.JobQueueName;
    try {
      const { jobQueueArn } = await batchClient().createJobQueue({
        jobQueueName: name,
        jobQueueType: params.JobQueueType,
        ...settings(params),
        tags: tagMap(params.Tags),
      } satisfies CreateJobQueueInput);
      if (!jobQueueArn) {
        throw new Error(
          `AWS Batch returned no ARN for ${name}. Check the job queue in AWS before you deploy again.`,
        );
      }
      return { JobQueueArn: jobQueueArn };
    } catch (error) {
      throw createError(error, "job queue", name);
    }
  },

  // The name and the type are left out, because Batch can't change them.
  read: async (key, context, params) => {
    const output = await describe(key.JobQueueArn);
    checkStatus(nameOf(key), output, context);
    return { ...key, ...readSettings(output, params) };
  },

  update: async (key, patch, params, _state, context) =>
    keepContext(context, async () => {
      const current = await describe(key.JobQueueArn);
      // A change is refused while another one runs. An INVALID queue can be
      // repaired by an update.
      if (current.status !== "INVALID" || context?.updated) {
        checkStatus(nameOf(key), current, context);
      }
      const changed = Object.keys(patch).some((name) => name !== "Tags");
      if (changed && !context?.updated) {
        try {
          // Batch removes the time limits if a request leaves them out, so the
          // request always has every setting. It keeps an environment list that
          // is left out, so a list that config no longer has is sent empty.
          await batchClient().updateJobQueue({
            jobQueue: key.JobQueueArn,
            ...("ComputeEnvironmentOrder" in patch && {
              computeEnvironmentOrder: [],
            }),
            ...("ServiceEnvironmentOrder" in patch && {
              serviceEnvironmentOrder: [],
            }),
            ...settings(params),
          } satisfies UpdateJobQueueInput);
        } catch (error) {
          throw mapToStandardError(error);
        }
        throw waiting(`AWS Batch to update ${nameOf(key)}`, context, {
          updated: true,
        });
      }
      if ("Tags" in patch) {
        await setTags(key.JobQueueArn, current.tags, params.Tags);
      }
    }),

  delete: (key, _state, context) =>
    keepContext(context, () => {
      const jobQueue = key.JobQueueArn;
      return deleteDisabled(nameOf(key), context, {
        read: () => unlessMissing(describe(jobQueue)),
        disable: () =>
          batchClient().updateJobQueue({ jobQueue, state: "DISABLED" }),
        delete: () => batchClient().deleteJobQueue({ jobQueue }),
      });
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing the job queue would end the jobs in it. Declare another queue with a new ID and name, submit jobs to it, then remove this one.";
    }
    if (!desired) return undefined;
    const [was, will] = [
      previous.SchedulingPolicyArn,
      desired.SchedulingPolicyArn,
    ];
    if (isUnknownAfterApply(will) || Boolean(was) === Boolean(will)) {
      return undefined;
    }
    return `AWS Batch can't ${will ? "add a fair-share policy to a queue without one" : "remove the fair-share policy of a queue"}. Declare another queue with a new ID and name instead.`;
  },
});

export type BatchJobQueueInstance = InstanceType<typeof BatchJobQueue>;

const nameOf = (key: { JobQueueArn: string }) =>
  key.JobQueueArn.split("/").pop()!;

async function describe(arn: string) {
  let found;
  try {
    found = await batchClient().describeJobQueues({ jobQueues: [arn] });
  } catch (error) {
    throw mapToStandardError(error);
  }
  const entry = found.jobQueues?.[0];
  if (!entry || entry.status === "DELETED") {
    throw new ResourceNotFoundError("The job queue was not found");
  }
  return entry;
}

const settings = (params: BatchJobQueueUpdateParams) => ({
  state: params.State ?? "ENABLED",
  priority: params.Priority,
  schedulingPolicyArn: params.SchedulingPolicyArn,
  // A queue has either compute or service environments, so an empty list isn't
  // sent for the other kind.
  ...(params.ComputeEnvironmentOrder?.length && {
    computeEnvironmentOrder: params.ComputeEnvironmentOrder,
  }),
  ...(params.ServiceEnvironmentOrder?.length && {
    serviceEnvironmentOrder: params.ServiceEnvironmentOrder,
  }),
  jobStateTimeLimitActions: params.JobStateTimeLimitActions ?? [],
});

function readSettings(
  output: Awaited<ReturnType<typeof describe>>,
  params: Partial<BatchJobQueueUpdateParams> | undefined,
) {
  const read = {
    State: output.state,
    Priority: output.priority,
    SchedulingPolicyArn: output.schedulingPolicyArn || undefined,
    ComputeEnvironmentOrder: output.computeEnvironmentOrder ?? [],
    ServiceEnvironmentOrder: output.serviceEnvironmentOrder ?? [],
    JobStateTimeLimitActions: output.jobStateTimeLimitActions ?? [],
    Tags: tagsOfMap(output.tags),
  };
  return inConfigOrder(read, params, [
    "ComputeEnvironmentOrder",
    "ServiceEnvironmentOrder",
    "JobStateTimeLimitActions",
  ]);
}
