import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetEventSourceMappingOutput } from "@notation/blueprints-aws-lambda";
import { values } from "@notation/blueprints-aws-lambda/event-source-mapping";
import { lambdaClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { iamPropagationError } from "src/resources/utils/lambda-mutation";
import { findOnlyInPages } from "src/resources/utils/paginate";
import { AwsSchema } from "src/resources/utils/types";
import type { LambdaRolePolicyInstance } from "./lambda-role-policy";

type EventSourceMappingParams = {
  EventSourceArn: string;
  FunctionName: string;
  BatchSize?: number;
  MaximumBatchingWindowInSeconds?: number;
  Enabled?: boolean;
  /**
   * `["ReportBatchItemFailures"]` lets the function return the messages that
   * failed, as `{ batchItemFailures }`, so Lambda retries only those.
   */
  FunctionResponseTypes?: "ReportBatchItemFailures"[];
  /** For SQS: the most instances of the function that the mapping invokes at once. */
  ScalingConfig?: { MaximumConcurrency?: number };
};

export type LambdaEventSourceMappingSchema = AwsSchema<{
  Key: { UUID: string };
  CreateParams: EventSourceMappingParams;
  UpdateParams: Omit<EventSourceMappingParams, "EventSourceArn">;
  ReadResult: Required<
    Pick<
      GetEventSourceMappingOutput,
      | "UUID"
      | "EventSourceArn"
      | "EventSourceMappingArn"
      | "FunctionArn"
      | "BatchSize"
      | "MaximumBatchingWindowInSeconds"
      | "State"
    >
  > &
    Pick<
      EventSourceMappingParams,
      "FunctionResponseTypes" | "ScalingConfig"
    > & {
      Enabled: boolean;
    };
}>;

export type LambdaEventSourceMappingDependencies = {
  /**
   * The policy that grants the function access to the event source. AWS
   * checks the role's permissions when the mapping is created, so the
   * mapping waits for the policy, though it reads nothing from it.
   */
  policy?: LambdaRolePolicyInstance;
};

const lambdaEventSourceMapping = resource<LambdaEventSourceMappingSchema>({
  type: "aws/lambda/LambdaEventSourceMapping",
  provider: "@notation/aws/resources",
  deletes: false,
});

const lambdaEventSourceMappingSchema = lambdaEventSourceMapping.defineSchema({
  UUID: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
    primaryKey: true,
  },
  EventSourceArn: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
    immutable: true,
  },
  EventSourceMappingArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
    immutable: true,
  },
  FunctionName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  FunctionArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  BatchSize: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10_000)),
  },
  MaximumBatchingWindowInSeconds: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(300)),
  },
  Enabled: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  FunctionResponseTypes: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.literal("ReportBatchItemFailures")),
  },
  ScalingConfig: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      MaximumConcurrency: v.optional(
        v.pipe(v.number(), v.integer(), v.minValue(2), v.maxValue(1_000)),
      ),
    }),
  },
  State: {
    propertyType: "computed",
    presence: "required",
    value: v.picklist(values.State),
    volatile: true,
  },
} as const);

const TRANSITIONAL_STATES = new Set<(typeof values.State)[number]>([
  "Creating",
  "Enabling",
  "Disabling",
  "Updating",
  "Deleting",
]);

/**
 * A mapping that has Lambda read batches of records from an event source,
 * such as an SQS queue, and invoke a function with them. Lambda assigns its
 * UUID, so a create whose outcome is unknown is found by the function and the
 * event source. Delete succeeds when the mapping is already gone.
 *
 * Follows the blueprint `aws/lambda/event-source-mapping` at version 2.3.2.
 */
export const LambdaEventSourceMapping = lambdaEventSourceMappingSchema
  .defineOperations({
    // Lambda refuses a second mapping of an SQS queue to the same function.
    // AWS checks the role's permissions on the event source when the mapping
    // is created, so the create waits for IAM to apply a new policy.
    create: async (params) => {
      assertBatchingWindow(params);
      try {
        const { UUID } = await lambdaClient().createEventSourceMapping(params);
        return { UUID };
      } catch (error) {
        throw iamPropagationError(error) ?? mapToStandardCreateError(error);
      }
    },

    // AWS assigns the UUID, so `find` matches on the function and the event
    // source. This class supports one mapping per function and source.
    // Lambda allows several mappings of one stream to one function, and
    // `find` fails when it finds more than one. A mapping that is being
    // deleted still shows in the list for a while, and is left out, so that
    // a create that follows a delete does not take it over.
    find: async (params) => {
      const mapping = await findOnlyInPages(
        async (Marker) => {
          try {
            const page = await lambdaClient().listEventSourceMappings({
              EventSourceArn: params.EventSourceArn,
              FunctionName: params.FunctionName,
              Marker,
            });
            return {
              Items: page.EventSourceMappings,
              NextToken: page.NextMarker,
            };
          } catch (error) {
            throw mapToStandardError(error);
          }
        },
        (item) => item.State !== "Deleting",
        `event source mapping from ${params.EventSourceArn} to the ` +
          `function ${params.FunctionName}`,
        (item) => item.UUID,
      );
      return { UUID: mapping.UUID };
    },

    read: async (key) => {
      const lambda = lambdaClient();
      let result: GetEventSourceMappingOutput;
      try {
        result = await lambda.getEventSourceMapping(key);
      } catch (error) {
        const known = matchError(error, lambda.getEventSourceMapping);
        if (known?.kind === "not found") {
          throw new ResourceNotFoundError(
            "Event source mapping was not found",
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
      if (TRANSITIONAL_STATES.has(result.State)) {
        throw new ResourceOperationPendingError(
          `Waiting for event source mapping to leave the ${result.State} state`,
          { retryAfterMs: 1_000 },
        );
      }
      return {
        UUID: result.UUID,
        EventSourceArn: result.EventSourceArn!,
        EventSourceMappingArn: result.EventSourceMappingArn,
        FunctionArn: result.FunctionArn,
        BatchSize: result.BatchSize,
        MaximumBatchingWindowInSeconds: result.MaximumBatchingWindowInSeconds,
        State: result.State,
        Enabled: result.State === "Enabled",
        FunctionResponseTypes: result.FunctionResponseTypes ?? [],
        ScalingConfig: result.ScalingConfig ?? {},
      };
    },

    // UpdateEventSourceMapping leaves an omitted field as it was, so a field
    // removed from config is reset to the API's default. An empty
    // FunctionResponseTypes or ScalingConfig removes the setting. A mapping
    // in a transitional state refuses the update, which is retried.
    update: async (key, patch, params) => {
      if ("BatchSize" in patch || "MaximumBatchingWindowInSeconds" in patch) {
        assertBatchingWindow(params);
      }
      const defaults: Omit<EventSourceMappingParams, "EventSourceArn"> = {
        FunctionName: params.FunctionName,
        BatchSize: defaultBatchSize(params.EventSourceArn),
        MaximumBatchingWindowInSeconds: 0,
        Enabled: true,
        FunctionResponseTypes: [],
        ScalingConfig: {},
      };
      const changes = Object.fromEntries(
        (Object.keys(patch) as (keyof typeof defaults)[]).map((name) => [
          name,
          patch[name] ?? defaults[name],
        ]),
      );
      try {
        await lambdaClient().updateEventSourceMapping({ ...key, ...changes });
      } catch (error) {
        throw iamPropagationError(error) ?? mapToStandardError(error);
      }
    },

    // A mapping in a transitional state refuses the delete, which is retried.
    delete: async (key) => {
      const lambda = lambdaClient();
      try {
        await lambda.deleteEventSourceMapping(key);
      } catch (error) {
        const known = matchError(error, lambda.deleteEventSourceMapping);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<LambdaEventSourceMappingDependencies>()
  .deriveParams(() => ({}));

export type LambdaEventSourceMappingInstance = InstanceType<
  typeof LambdaEventSourceMapping
>;

// SQS and Amazon MQ sources default to 10 records a batch; streams to 100.
function defaultBatchSize(eventSourceArn: string): number {
  return /^arn:[^:]+:(sqs|mq):/.test(eventSourceArn) ? 10 : 100;
}

/**
 * Throws when an SQS mapping has a batch size over 10 and no batching window.
 * CreateEventSourceMapping refuses the pair, but UpdateEventSourceMapping
 * accepts a window of 0 that is sent without the batch size, which leaves a
 * mapping that Lambda refuses to create again.
 */
function assertBatchingWindow(params: EventSourceMappingParams): void {
  const { EventSourceArn, BatchSize = 0 } = params;
  if (!/^arn:[^:]+:sqs:/.test(EventSourceArn) || BatchSize <= 10) return;
  if (params.MaximumBatchingWindowInSeconds) return;
  throw new Error(
    `The event source mapping of ${EventSourceArn} has BatchSize ${BatchSize}, which needs a MaximumBatchingWindowInSeconds of at least 1. Set the window, or a BatchSize of at most 10.`,
  );
}
