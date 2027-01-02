// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeContributorInsightsOutput } from "@notation/blueprints-aws-dynamodb";
import { values } from "@notation/blueprints-aws-dynamodb/contributor-insights";
import { dynamoDbClient } from "src/resources/utils/aws-clients";
import { orMissing, readOrMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { keepContext, waiting } from "src/resources/utils/wait";
import { STALE_READS, tableName } from "./shared";
import { Table } from "./table";

export type DynamoDBContributorInsightsKey = {
  TableName: string;
  IndexName?: string;
};

export type DynamoDBContributorInsightsUpdateParams = {
  ContributorInsightsMode?: (typeof values.ContributorInsightsMode)[number];
};

export type DynamoDBContributorInsightsSchema = {
  Key: DynamoDBContributorInsightsKey;
  CreateParams: DynamoDBContributorInsightsKey &
    DynamoDBContributorInsightsUpdateParams;
  UpdateParams: DynamoDBContributorInsightsUpdateParams;
  ReadResult: {};
};

const dynamoDBContributorInsights = resource<DynamoDBContributorInsightsSchema>(
  {
    type: "aws/dynamodb/DynamoDBContributorInsights",
    provider: "@notation/aws/resources",
    // Disabling deletes the CloudWatch rules. The blueprint doesn't say that
    // their data can be read afterwards.
    deletes: "the history of the most used keys",
    untested: true,
    requireCreateResult: true,
    // The blueprint doesn't say how soon a read shows an enabled setting.
    readLagsCreate: true,
    // The setting belongs to the table, and is lost with it.
    blocksDeleteOf: [Table.type],
  },
);

const fixedMessage = (name: string) =>
  `${name} of Contributor Insights can't change. Set it back, and declare another resource with its own ID for the other table or index.`;

const dynamoDBContributorInsightsSchema =
  dynamoDBContributorInsights.defineSchema({
    TableName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: tableName,
      rejectReplace: () => fixedMessage("TableName"),
    },
    /** A global secondary index. Empty for the table itself. */
    IndexName: {
      propertyType: "param",
      presence: "optional",
      secondaryKey: true,
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^([a-zA-Z0-9_.-]{3,255})?$/,
          "Expected 3 to 255 letters, digits and _ . -",
        ),
      ),
      default: "",
      rejectReplace: () => fixedMessage("IndexName"),
    },
    /** Which keys to track: those most used and throttled, or only throttled. */
    ContributorInsightsMode: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(values.ContributorInsightsMode),
      default: "ACCESSED_AND_THROTTLED_KEYS",
    },
  } as const);

/**
 * Untested. Replacement is disabled. Tracks the keys of a DynamoDB table or
 * index that are used or throttled most. Every table has this setting, so
 * create turns it on and delete turns it off. Create fails when it is on, and
 * deploy doesn't take it over.
 *
 * Follows the blueprint `aws/dynamodb/contributor-insights` at version 1.1.0.
 */
export const DynamoDBContributorInsights =
  dynamoDBContributorInsightsSchema.defineOperations({
    create: async (params) => {
      const live = await describe(params);
      const status = live.ContributorInsightsStatus;
      if (status === "ENABLED" || status === "ENABLING") {
        throw new Error(
          `${nameOf(params)} is already on, and Notation can't confirm that this deployment turned it on. If you changed the ID of the resource in your code, change it back. Otherwise, turn it off in DynamoDB and deploy again.`,
        );
      }
      if (status === "DISABLING") {
        // Without a context, because this create has changed nothing yet.
        throw new ResourceOperationPendingError(
          `Waiting for ${nameOf(params)}, which is ${status}`,
          { retryAfterMs: 5_000 },
        );
      }
      try {
        await enable(params, params);
      } catch (error) {
        throw mapToStandardCreateError(error, {
          known: matchError(error, dynamoDbClient().updateContributorInsights),
        });
      }
      enabled.add(idOf(params));
    },

    // The read waits until the setting is on, and not the create, so that a
    // deploy that stops meanwhile has already recorded it.
    read: async (key, context) => {
      const live = await describe(key);
      const status = live.ContributorInsightsStatus;
      if (status === "ENABLING" || status === "DISABLING") {
        throw waiting(`${nameOf(key)}, which is ${status}`, context);
      }
      if (status === "FAILED" && enabled.delete(idOf(key))) {
        throw new Error(
          `DynamoDB couldn't turn on ${nameOf(key)}. ${reasonOf(live)}`,
        );
      }
      // Deploy turns the setting on again.
      if (status !== "ENABLED") throw notFound();
      enabled.delete(idOf(key));
      return {
        TableName: key.TableName,
        IndexName: indexOf(key) ?? "",
        ContributorInsightsMode: modeOf(live),
      };
    },

    update: async (key, _patch, params, _state, context) =>
      keepContext(context, async () => {
        const live = await describe(key);
        const status = live.ContributorInsightsStatus;
        if (status === "ENABLING" || status === "DISABLING") {
          throw waiting(`${nameOf(key)}, which is ${status}`, context);
        }
        if (status === "ENABLED" && modeOf(live) === modeOf(params)) return;
        if (!context?.sent) {
          try {
            await enable(key, params);
          } catch (error) {
            throw mapToStandardError(error);
          }
        } else if (status === "FAILED" && !mayBeStale(context)) {
          throw new Error(
            `DynamoDB couldn't change ${nameOf(key)}. ${reasonOf(live)}`,
          );
        }
        throw waiting(
          `DynamoDB to change ${nameOf(key)}`,
          context,
          sent(context),
        );
      }),

    delete: async (key, _state, context) =>
      keepContext(context, async () => {
        const live = await orMissing(describe(key));
        const status = live?.ContributorInsightsStatus;
        if (!live || status === "DISABLED") return;
        if (status === "ENABLING" || status === "DISABLING") {
          throw waiting(`${nameOf(key)}, which is ${status}`, context);
        }
        if (!context?.sent) {
          const dynamodb = dynamoDbClient();
          try {
            await dynamodb.updateContributorInsights({
              ...request(key),
              ContributorInsightsAction: "DISABLE",
            });
          } catch (error) {
            const known = matchError(error, dynamodb.updateContributorInsights);
            if (known?.kind === "not found") return;
            throw mapToStandardError(error, { known });
          }
        } else if (status === "FAILED" && !mayBeStale(context)) {
          throw new Error(
            `DynamoDB couldn't turn off ${nameOf(key)}. ${reasonOf(live)}`,
          );
        }
        throw waiting(
          `DynamoDB to turn off ${nameOf(key)}`,
          context,
          sent(context),
        );
      }),
  });

export type DynamoDBContributorInsightsInstance = InstanceType<
  typeof DynamoDBContributorInsights
>;

type Context = Parameters<typeof waiting>[1];

/** The settings that this run turned on, until a read shows the result. */
const enabled = new Set<string>();

/** Remembers the call, and after how many waits deploy made it. */
const sent = (context: Context) => ({
  sent: true,
  sentAt: context?.sentAt ?? Number(context?.waits ?? 0),
});

/** Whether a read can still show the failure from before the call. */
const mayBeStale = (context: Context) =>
  Number(context?.waits ?? 0) - Number(context?.sentAt ?? 0) <= STALE_READS;

const idOf = (key: DynamoDBContributorInsightsKey) =>
  JSON.stringify([key.TableName, indexOf(key)]);

const indexOf = (key: DynamoDBContributorInsightsKey) =>
  key.IndexName || undefined;

const nameOf = (key: DynamoDBContributorInsightsKey) =>
  `Contributor Insights of ${indexOf(key) ? `the index ${key.IndexName} of ` : ""}the table ${key.TableName}`;

const modeOf = (value: DynamoDBContributorInsightsUpdateParams) =>
  value.ContributorInsightsMode ?? "ACCESSED_AND_THROTTLED_KEYS";

const reasonOf = ({ FailureException }: DescribeContributorInsightsOutput) =>
  `${FailureException ? `${FailureException.ExceptionName}: ${FailureException.ExceptionDescription} ` : ""}Check the limit on CloudWatch Contributor Insights rules and the permissions of the identity that deploys, then try again.`;

const notFound = () =>
  new ResourceNotFoundError("DynamoDBContributorInsights was not found");

const request = (key: DynamoDBContributorInsightsKey) => ({
  TableName: key.TableName,
  IndexName: indexOf(key),
});

/** Throws the error for a missing resource without the table or the index. */
const describe = (key: DynamoDBContributorInsightsKey) =>
  readOrMissing("DynamoDBContributorInsights", () =>
    dynamoDbClient().describeContributorInsights(request(key)),
  );

// DynamoDB goes back to the default if a request leaves out the mode.
const enable = (
  key: DynamoDBContributorInsightsKey,
  params: DynamoDBContributorInsightsUpdateParams,
) =>
  dynamoDbClient().updateContributorInsights({
    ...request(key),
    ContributorInsightsAction: "ENABLE",
    ContributorInsightsMode: modeOf(params),
  });
