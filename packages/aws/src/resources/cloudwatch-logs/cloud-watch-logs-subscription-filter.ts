// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type {
  DescribeSubscriptionFiltersOutput,
  PutSubscriptionFilterInput,
} from "@notation/blueprints-aws-cloudwatch-logs";
import {
  values,
  type SubscriptionFilterDistribution,
} from "@notation/blueprints-aws-cloudwatch-logs/subscription-filter";
import { LambdaLogGroup } from "src/resources/lambda/lambda-log-group";
import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { inConfigOrder } from "src/resources/utils/config-order";
import { findEntry } from "src/resources/utils/find-entry";
import { AwsSchema } from "src/resources/utils/types";

export type CloudWatchLogsSubscriptionFilterKey = {
  LogGroupName: string;
  FilterName: string;
};

export type CloudWatchLogsSubscriptionFilterUpdateParams = {
  FilterPattern: string;
  DestinationArn: string;
  RoleArn?: string | null;
  Distribution?: SubscriptionFilterDistribution;
  ApplyOnTransformedLogs?: boolean;
  FieldSelectionCriteria?: string | null;
  EmitSystemFields?: string[] | null;
};

export type CloudWatchLogsSubscriptionFilterCreateParams =
  CloudWatchLogsSubscriptionFilterKey &
    CloudWatchLogsSubscriptionFilterUpdateParams;

export type CloudWatchLogsSubscriptionFilterSchema = AwsSchema<{
  Key: CloudWatchLogsSubscriptionFilterKey;
  CreateParams: CloudWatchLogsSubscriptionFilterCreateParams;
  UpdateParams: CloudWatchLogsSubscriptionFilterUpdateParams;
  ReadResult: Required<CloudWatchLogsSubscriptionFilterUpdateParams>;
}>;

const cloudWatchLogsSubscriptionFilter =
  resource<CloudWatchLogsSubscriptionFilterSchema>({
    type: "aws/cloudwatch-logs/CloudWatchLogsSubscriptionFilter",
    provider: "@notation/aws/resources",
    deletes: false,
    // PutSubscriptionFilter overwrites a filter that exists.
    requireCreateResult: true,
    // Only the key replaces a filter, so both can exist.
    replaceCreatesFirst: true,
    // The filters of a log group go with it, and a new one doesn't get them.
    blocksDeleteOf: [LambdaLogGroup.type],
  });

const cloudWatchLogsSubscriptionFilterSchema =
  cloudWatchLogsSubscriptionFilter.defineSchema({
    /** The name of the log group, not its ARN. */
    LogGroupName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[.\-_/#A-Za-z0-9]{1,512}$/,
          "Expected the name of a log group: 1 to 512 letters, digits and . - _ / #",
        ),
      ),
    },
    /** A name that is unique in the log group. */
    FilterName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[^:*]{1,512}$/,
          "Expected 1 to 512 characters without : and *",
        ),
      ),
    },
    /** Which log events to send. `""` matches every event. */
    FilterPattern: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(v.string(), v.maxLength(1_024)),
    },
    /**
     * The ARN of a Lambda function, Kinesis stream or Firehose delivery stream
     * in this account, or of a logical destination in another one.
     */
    DestinationArn: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.string(),
        v.startsWith("arn:", "Expected the ARN of a destination"),
      ),
    },
    /**
     * The role that CloudWatch Logs uses to write to a stream. A Lambda
     * function needs a `LambdaPermission` instead.
     */
    RoleArn: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(
        v.pipe(
          v.string(),
          v.startsWith("arn:", "Expected the ARN of an IAM role"),
        ),
      ),
      default: null,
    },
    /**
     * Only for a Kinesis stream. `ByLogStream` sends the events of a log stream
     * to the same shard, and `Random` spreads them over the shards.
     */
    Distribution: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(values.distribution),
      default: "ByLogStream",
    },
    /** Only for a log group with an active transformer. */
    ApplyOnTransformedLogs: {
      propertyType: "param",
      presence: "optional",
      value: v.boolean(),
      default: false,
    },
    /** Limits the filter by account or region, such as `@aws.region = "us-east-1"`. */
    FieldSelectionCriteria: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(v.pipe(v.string(), v.minLength(1), v.maxLength(2_000))),
      default: null,
    },
    /** System fields to add to each event, such as `@aws.account`. */
    EmitSystemFields: {
      propertyType: "param",
      presence: "optional",
      value: v.nullable(
        v.pipe(v.array(v.pipe(v.string(), v.minLength(1))), v.minLength(1)),
      ),
      default: null,
    },
  } as const);

/**
 * Sends the log events of a log group that match a pattern to a Lambda function
 * or a stream. Deploy reads the filter before it creates it, and refuses one
 * that exists. If someone else creates it between the read and the create,
 * deploy overwrites it.
 *
 * Follows the blueprint `aws/cloudwatch-logs/subscription-filter` at version
 * 1.0.0.
 */
export const CloudWatchLogsSubscriptionFilter =
  cloudWatchLogsSubscriptionFilterSchema.defineOperations({
    create: async (params) => {
      if (await findFilter(params)) {
        throw new Error(
          `The log group ${params.LogGroupName} already has a subscription filter named ${params.FilterName}, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the filter. Check it in CloudWatch Logs. Delete it and deploy again only if it is yours.`,
        );
      }
      const cloudWatchLogs = cloudWatchLogsClient();
      try {
        await cloudWatchLogs.putSubscriptionFilter(putRequest(params, params));
      } catch (error) {
        throw destinationError(error) ?? mapToStandardCreateError(error);
      }
    },

    read: async (key, _context, params) => {
      const filter = await findFilter(key);
      if (!filter) {
        throw new ResourceNotFoundError(
          "CloudWatchLogsSubscriptionFilter was not found",
        );
      }
      const live = {
        LogGroupName: key.LogGroupName,
        FilterName: key.FilterName,
        FilterPattern: filter.filterPattern ?? "",
        // A filter that someone pointed at an OTLP endpoint has no ARN.
        DestinationArn: filter.destinationArn ?? "",
        RoleArn: filter.roleArn ?? null,
        Distribution: filter.distribution ?? "ByLogStream",
        ApplyOnTransformedLogs: filter.applyOnTransformedLogs ?? false,
        FieldSelectionCriteria: filter.fieldSelectionCriteria || null,
        EmitSystemFields: filter.emitSystemFields?.length
          ? filter.emitSystemFields
          : null,
      };
      // CloudWatch Logs sorts the fields.
      return inConfigOrder(live, params, ["EmitSystemFields"]);
    },

    // A put replaces the whole filter.
    update: async (key, _patch, params) => {
      const cloudWatchLogs = cloudWatchLogsClient();
      try {
        await cloudWatchLogs.putSubscriptionFilter(putRequest(key, params));
      } catch (error) {
        throw destinationError(error) ?? mapToStandardError(error);
      }
    },

    delete: async (key) => {
      const cloudWatchLogs = cloudWatchLogsClient();
      try {
        await cloudWatchLogs.deleteSubscriptionFilter({
          logGroupName: key.LogGroupName,
          filterName: key.FilterName,
        });
      } catch (error) {
        const known = matchError(
          error,
          cloudWatchLogs.deleteSubscriptionFilter,
        );
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  });

export type CloudWatchLogsSubscriptionFilterInstance = InstanceType<
  typeof CloudWatchLogsSubscriptionFilter
>;

type Filter = DescribeSubscriptionFiltersOutput["subscriptionFilters"][number];

/** Returns undefined if the filter or its log group doesn't exist. */
async function findFilter(
  key: CloudWatchLogsSubscriptionFilterKey,
): Promise<Filter | undefined> {
  const cloudWatchLogs = cloudWatchLogsClient();
  try {
    return await findEntry(
      async (nextToken) => {
        const page = await cloudWatchLogs.describeSubscriptionFilters({
          logGroupName: key.LogGroupName,
          nextToken,
        });
        return { entries: page.subscriptionFilters, next: page.nextToken };
      },
      (filter) => [filter.logGroupName, filter.filterName],
      [key.LogGroupName, key.FilterName],
    );
  } catch (error) {
    const known = matchError(error, cloudWatchLogs.describeSubscriptionFilters);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

const putRequest = (
  key: CloudWatchLogsSubscriptionFilterKey,
  params: CloudWatchLogsSubscriptionFilterUpdateParams,
): PutSubscriptionFilterInput => ({
  logGroupName: key.LogGroupName,
  filterName: key.FilterName,
  filterPattern: params.FilterPattern,
  destinationArn: params.DestinationArn,
  roleArn: params.RoleArn ?? undefined,
  distribution: params.Distribution ?? "ByLogStream",
  applyOnTransformedLogs: params.ApplyOnTransformedLogs ?? false,
  fieldSelectionCriteria: params.FieldSelectionCriteria ?? undefined,
  emitSystemFields: params.EmitSystemFields ?? undefined,
});

// CloudWatch Logs calls the destination before it stores the filter. It refuses
// a filter with one of these messages while a new permission or role doesn't
// apply yet, and also if the permission is missing.
const DESTINATION_MESSAGES = [
  "Could not execute the lambda function",
  "Could not deliver test message to specified",
];

/**
 * Returns a pending error if the destination refused the test, so that deploy
 * tries again. Returns undefined for any other error.
 */
function destinationError(
  error: unknown,
): ResourceOperationPendingError | undefined {
  if (
    !(error instanceof Error) ||
    errorMetadata(error)?.code !== "InvalidParameterException" ||
    !DESTINATION_MESSAGES.some((start) => error.message.startsWith(start))
  ) {
    return undefined;
  }
  return new ResourceOperationPendingError(
    `Waiting for the destination to accept CloudWatch Logs: ${error.message}`,
    {
      retryAfterMs: 2_000,
      cause: error,
      advice:
        "Check that the destination exists, and that a LambdaPermission or the role in RoleArn lets CloudWatch Logs use it.",
    },
  );
}
