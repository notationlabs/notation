// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeKinesisStreamingDestinationOutput } from "@notation/blueprints-aws-dynamodb";
import { values } from "@notation/blueprints-aws-dynamodb/kinesis-streaming-destination";
import { dynamoDbClient } from "src/resources/utils/aws-clients";
import { orMissing, readOrMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { keepContext, waiting } from "src/resources/utils/wait";
import { tableName } from "./shared";
import { Table } from "./table";

export type DynamoDBKinesisStreamingDestinationKey = {
  TableName: string;
  StreamArn: string;
};

export type DynamoDBKinesisStreamingDestinationUpdateParams = {
  ApproximateCreationDateTimePrecision?: (typeof values.ApproximateCreationDateTimePrecision)[number];
};

export type DynamoDBKinesisStreamingDestinationSchema = {
  Key: DynamoDBKinesisStreamingDestinationKey;
  CreateParams: DynamoDBKinesisStreamingDestinationKey &
    DynamoDBKinesisStreamingDestinationUpdateParams;
  UpdateParams: DynamoDBKinesisStreamingDestinationUpdateParams;
  ReadResult: {};
};

const dynamoDBKinesisStreamingDestination =
  resource<DynamoDBKinesisStreamingDestinationSchema>({
    type: "aws/dynamodb/DynamoDBKinesisStreamingDestination",
    provider: "@notation/aws/resources",
    deletes: false,
    untested: true,
    requireCreateResult: true,
    // The blueprint doesn't say how soon a read shows an enabled destination.
    readLagsCreate: true,
    // The setting belongs to the table, and is lost with it.
    blocksDeleteOf: [Table.type],
  });

const fixedMessage = (name: string) =>
  `${name} of a Kinesis destination can't change, because a table sends its changes to one stream at a time. Set ${name} back. To move to another stream, remove this resource and deploy, then declare it with the new stream. The changes that are made in between reach neither stream.`;

const dynamoDBKinesisStreamingDestinationSchema =
  dynamoDBKinesisStreamingDestination.defineSchema({
    TableName: {
      propertyType: "param",
      presence: "required",
      secondaryKey: true,
      immutable: true,
      value: tableName,
      rejectReplace: () => fixedMessage("TableName"),
    },
    /** A Kinesis data stream in the account and region of the table. */
    StreamArn: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.pipe(
        v.string(),
        v.maxLength(1_024),
        v.regex(
          /^arn:[^:]+:kinesis:[^:]+:\d{12}:stream\/[a-zA-Z0-9_.-]+$/,
          "Expected the ARN of a Kinesis data stream",
        ),
      ),
      rejectReplace: () => fixedMessage("StreamArn"),
    },
    /** The precision of the time in each record. */
    ApproximateCreationDateTimePrecision: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(values.ApproximateCreationDateTimePrecision),
      default: "MILLISECOND",
    },
  } as const);

/**
 * Untested. Replacement is disabled. Sends the item changes of a DynamoDB table
 * to a Kinesis data stream. A table has one active stream, so create fails when
 * the table already sends its changes to a stream.
 *
 * Follows the blueprint `aws/dynamodb/kinesis-streaming-destination` at version
 * 1.1.2.
 */
export const DynamoDBKinesisStreamingDestination =
  dynamoDBKinesisStreamingDestinationSchema.defineOperations({
    create: async (params) => {
      const { TableName, StreamArn } = params;
      // A disabled destination stays in the list, and nobody uses it.
      const active = (await listDestinations(TableName)).find(
        ({ DestinationStatus }) => !isOff(DestinationStatus),
      );
      if (active?.DestinationStatus === "DISABLING") {
        // Without a context, because this create has changed nothing yet.
        throw new ResourceOperationPendingError(
          `Waiting for DynamoDB to disable the Kinesis destination ${active.StreamArn} of the table ${TableName}`,
          { retryAfterMs: 5_000 },
        );
      }
      if (active) {
        throw new Error(
          active.StreamArn === StreamArn
            ? `The table ${TableName} already sends its changes to ${StreamArn}, and Notation can't confirm that this deployment set that up. If an earlier deploy was interrupted and did it, disable the destination in DynamoDB and deploy again.`
            : `The table ${TableName} already sends its changes to ${active.StreamArn}, and DynamoDB allows one stream. Disable that destination first if you don't need it. If your code had it until now, deploy without it first, then add the new one.`,
        );
      }
      const dynamodb = dynamoDbClient();
      try {
        await dynamodb.enableKinesisStreamingDestination({
          TableName,
          StreamArn,
          EnableKinesisStreamingConfiguration: {
            ApproximateCreationDateTimePrecision: precisionOf(params),
          },
        });
      } catch (error) {
        throw mapToStandardCreateError(error, {
          known: matchError(error, dynamodb.enableKinesisStreamingDestination),
        });
      }
      enabled.add(idOf(params));
    },

    // The read waits until the destination is active, and not the create, so
    // that a deploy that stops meanwhile has already recorded it.
    read: async (key, context) => {
      const live = await findDestination(key);
      const status = live?.DestinationStatus;
      if (live && !isOff(status) && status !== "ACTIVE") {
        throw waiting(`${nameOf(key)}, which is ${status}`, context);
      }
      if (status === "ENABLE_FAILED" && enabled.delete(idOf(key))) {
        throw new Error(
          `DynamoDB couldn't enable ${nameOf(key)}: ${live?.DestinationStatusDescription ?? "it gave no reason"}. DynamoDB also reports a stream that doesn't exist as a missing permission. Check that the stream is in the region of the table, and that the identity that deploys has kinesis:PutRecords and kinesis:DescribeStream on it. Then deploy again.`,
        );
      }
      // Deploy enables a destination again that is off.
      if (!live || isOff(status)) {
        throw new ResourceNotFoundError(
          "DynamoDBKinesisStreamingDestination was not found",
        );
      }
      enabled.delete(idOf(key));
      return {
        TableName: key.TableName,
        StreamArn: key.StreamArn,
        ApproximateCreationDateTimePrecision: precisionOf(live),
      };
    },

    update: async (key, _patch, params, _state, context) =>
      keepContext(context, async () => {
        const live = await findDestination(key);
        const status = live?.DestinationStatus;
        if (!live || isOff(status)) {
          throw new ResourceNotFoundError(
            "DynamoDBKinesisStreamingDestination was not found",
          );
        }
        if (status !== "ACTIVE") {
          throw waiting(`${nameOf(key)}, which is ${status}`, context);
        }
        const precision = precisionOf(params);
        // DynamoDB refuses an update that changes nothing.
        if (precisionOf(live) === precision) return;
        if (!context?.sent) {
          const dynamodb = dynamoDbClient();
          try {
            await dynamodb.updateKinesisStreamingDestination({
              ...key,
              UpdateKinesisStreamingConfiguration: {
                ApproximateCreationDateTimePrecision: precision,
              },
            });
          } catch (error) {
            const known = matchError(
              error,
              dynamodb.updateKinesisStreamingDestination,
            );
            // The limit is for 24 hours, so trying again now doesn't help.
            if (known?.code === "LimitExceededException") {
              throw new Error(
                `DynamoDB allows three changes of ApproximateCreationDateTimePrecision in 24 hours, and ${nameOf(key)} had them. Deploy again later to finish this change.`,
                { cause: error },
              );
            }
            throw mapToStandardError(error, { known });
          }
        }
        throw waiting(`DynamoDB to change ${nameOf(key)}`, context, {
          sent: true,
        });
      }),

    // The disabled destination stays in the list. No call removes it.
    delete: async (key, _state, context) =>
      keepContext(context, async () => {
        const live = await findDestination(key);
        const status = live?.DestinationStatus;
        if (!live || isOff(status)) return;
        if (status === "ACTIVE" && !context?.sent) {
          const dynamodb = dynamoDbClient();
          try {
            await dynamodb.disableKinesisStreamingDestination(key);
          } catch (error) {
            const known = matchError(
              error,
              dynamodb.disableKinesisStreamingDestination,
            );
            if (known?.kind === "not found") return;
            // The SDK sends the request again when an answer is lost, and
            // DynamoDB then refuses it because the destination is no longer
            // active.
            const now = await findDestination(key);
            if (now?.DestinationStatus === "ACTIVE") {
              throw mapToStandardError(error, { known });
            }
          }
        }
        throw waiting(`DynamoDB to disable ${nameOf(key)}`, context, {
          sent: context?.sent || status === "ACTIVE",
        });
      }),
  });

export type DynamoDBKinesisStreamingDestinationInstance = InstanceType<
  typeof DynamoDBKinesisStreamingDestination
>;

type LiveDestination =
  DescribeKinesisStreamingDestinationOutput["KinesisDataStreamDestinations"][number];

/**
 * The destinations that this run enabled, until a read shows the result. In
 * them, a failure is that of this run, and deploy reports it. Later runs enable
 * a failed destination again.
 */
const enabled = new Set<string>();

const idOf = (key: DynamoDBKinesisStreamingDestinationKey) =>
  JSON.stringify([key.TableName, key.StreamArn]);

const nameOf = (key: DynamoDBKinesisStreamingDestinationKey) =>
  `the Kinesis destination ${key.StreamArn} of the table ${key.TableName}`;

const isOff = (status: string | undefined) =>
  status === "DISABLED" || status === "ENABLE_FAILED";

/** DynamoDB leaves out the precision unless someone set it. */
const precisionOf = (value: DynamoDBKinesisStreamingDestinationUpdateParams) =>
  value.ApproximateCreationDateTimePrecision ?? "MILLISECOND";

async function listDestinations(TableName: string): Promise<LiveDestination[]> {
  const output = await readOrMissing(`The table ${TableName}`, () =>
    dynamoDbClient().describeKinesisStreamingDestination({ TableName }),
  );
  return output.KinesisDataStreamDestinations ?? [];
}

/** Returns undefined if the table doesn't exist, or never had the stream. */
const findDestination = async (key: DynamoDBKinesisStreamingDestinationKey) =>
  (await orMissing(listDestinations(key.TableName)))?.find(
    ({ StreamArn }) => StreamArn === key.StreamArn,
  );
