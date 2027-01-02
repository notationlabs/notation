// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { DescribeDestinationsOutput } from "@notation/blueprints-aws-cloudwatch-logs";
import { tagsValue } from "src/resources/tags";
import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import {
  observedPolicy,
  parsePolicy,
  policyDocument,
  type PolicyDocument,
} from "src/resources/utils/policy-document";
import { tagMap, type Tags } from "src/resources/utils/tags";
import { samePolicy } from "src/resources/s3-policy-document";
import { destinationError, readTags, writeTags } from "./shared";

export type CloudWatchLogsDestinationKey = { DestinationName: string };

export type CloudWatchLogsDestinationUpdateParams = {
  TargetArn: string;
  RoleArn: string;
  AccessPolicy: PolicyDocument;
  ForceUpdate?: boolean;
  Tags?: Tags;
};

export type CloudWatchLogsDestinationSchema = {
  Key: CloudWatchLogsDestinationKey;
  CreateParams: CloudWatchLogsDestinationKey &
    CloudWatchLogsDestinationUpdateParams;
  UpdateParams: CloudWatchLogsDestinationUpdateParams;
  ReadResult: { Arn: string };
};

const NAME = "CloudWatchLogsDestination";

const cloudWatchLogsDestination = resource<CloudWatchLogsDestinationSchema>({
  type: "aws/cloudwatch-logs/CloudWatchLogsDestination",
  provider: "@notation/aws/resources",
  // A delete disables the subscription filters that use the destination, also
  // those of other accounts.
  deletes: "log delivery from the accounts that use it",
  // PutDestination changes a destination with the name, whoever made it.
  requireCreateResult: true,
  // The blueprint doesn't say how soon a list has a new destination.
  readLagsCreate: true,
});

const cloudWatchLogsDestinationSchema = cloudWatchLogsDestination.defineSchema({
  /** Unique in the account and region. */
  DestinationName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(/^[^:*]{1,512}$/, "Expected 1 to 512 characters without : and *"),
    ),
    rejectReplace: () =>
      "DestinationName can't change, because other accounts send their logs to this destination. Set it back. To move to another name, declare a second destination with its own ID, move the subscription filters to it, and then remove this one.",
  },
  /** The ARN of the Kinesis or Firehose stream that gets the log events. */
  TargetArn: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.startsWith("arn:", "Expected the ARN of a stream"),
    ),
  },
  /** The role that CloudWatch Logs uses to write to the stream. */
  RoleArn: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.startsWith("arn:", "Expected the ARN of an IAM role"),
    ),
  },
  /** Which accounts can send their log events to the destination. */
  AccessPolicy: {
    propertyType: "param",
    presence: "required",
    value: policyDocument(5_120),
  },
  /**
   * Set it to change the policy from single accounts to an organization, after
   * the subscription filters of the senders are updated. AWS never returns it.
   */
  ForceUpdate: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
  /** What the subscription filters of other accounts send their events to. */
  Arn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

/**
 * Lets other accounts send the events of their log groups to a Kinesis or
 * Firehose stream in this account. Deploy reads the destination before it
 * creates it, and refuses one that exists. If someone else creates it between
 * the read and the create, deploy overwrites it.
 *
 * Follows the blueprints `aws/cloudwatch-logs/destination` at version 1.0.0 and
 * `aws/cloudwatch-logs/log-group` at version 1.3.0.
 */
export const CloudWatchLogsDestination =
  cloudWatchLogsDestinationSchema.defineOperations({
    create: async (params, context) => {
      const name = params.DestinationName;
      if (!createdKey(context)) {
        if (await orMissing(findDestination(name))) {
          throw new Error(
            `A CloudWatch Logs destination named ${name} already exists, and Notation can't confirm that this deployment created it. Choose another name. If an earlier deploy was interrupted and made this destination, delete it and deploy again.`,
          );
        }
        try {
          await cloudWatchLogsClient().putDestination({
            ...destinationRequest(params),
            tags: tagMap(params.Tags),
          });
        } catch (error) {
          throw destinationError(error) ?? mapToStandardCreateError(error);
        }
      }
      // A new destination has no policy, so nobody can use it yet.
      await finishCreate(NAME, name, context, () => putPolicy(params));
    },

    read: async ({ DestinationName }, _context, params) => {
      checkCreated(NAME, DestinationName);
      const live = await findDestination(DestinationName);
      return {
        DestinationName,
        TargetArn: live.targetArn,
        RoleArn: live.roleArn,
        AccessPolicy: observedPolicy(policyOf(live), params?.AccessPolicy),
        Tags: await readTags(NAME, live.arn),
        Arn: live.arn,
      };
    },

    update: async ({ DestinationName }, patch, params) => {
      const wanted = { ...params, DestinationName };
      if ("TargetArn" in patch || "RoleArn" in patch) {
        try {
          await cloudWatchLogsClient().putDestination(
            destinationRequest(wanted),
          );
        } catch (error) {
          throw destinationError(error) ?? mapToStandardError(error);
        }
      }
      // The blueprint doesn't say that PutDestination keeps the policy and the
      // tags, so this compares both.
      const live = await findDestination(DestinationName);
      if (
        "AccessPolicy" in patch ||
        !samePolicy(policyOf(live), params.AccessPolicy)
      ) {
        await change(() => putPolicy(wanted));
      }
      await writeTags(live.arn, await readTags(NAME, live.arn), params.Tags);
    },

    delete: ({ DestinationName }) =>
      remove(() =>
        cloudWatchLogsClient().deleteDestination({
          destinationName: DestinationName,
        }),
      ),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this CloudWatchLogsDestination would disable the subscription filters that send logs to it, also those of other accounts. To move them, declare a second destination with its own ID and name, point the filters to it, and then remove this one."
        : undefined,
  });

export type CloudWatchLogsDestinationInstance = InstanceType<
  typeof CloudWatchLogsDestination
>;

type Destination = NonNullable<
  DescribeDestinationsOutput["destinations"]
>[number];

/** Throws the error for a missing resource without the destination. */
async function findDestination(name: string): Promise<Destination> {
  const live = await readOrMissing(NAME, () =>
    findEntry(
      async (nextToken) => {
        const page = await cloudWatchLogsClient().describeDestinations({
          DestinationNamePrefix: name,
          nextToken,
        });
        return { entries: page.destinations, next: page.nextToken };
      },
      (entry) => [entry.destinationName],
      [name],
    ),
  );
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}

const policyOf = (live: Destination): PolicyDocument =>
  parsePolicy(live.accessPolicy) ?? { Version: "2012-10-17", Statement: [] };

const destinationRequest = (
  params: CloudWatchLogsDestinationSchema["CreateParams"],
) => ({
  destinationName: params.DestinationName,
  targetArn: params.TargetArn,
  roleArn: params.RoleArn,
});

const putPolicy = (params: CloudWatchLogsDestinationSchema["CreateParams"]) =>
  cloudWatchLogsClient().putDestinationPolicy({
    destinationName: params.DestinationName,
    accessPolicy: JSON.stringify(params.AccessPolicy),
    forceUpdate: params.ForceUpdate,
  });
