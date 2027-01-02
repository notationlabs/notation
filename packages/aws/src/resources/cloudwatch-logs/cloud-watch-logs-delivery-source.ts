// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetDeliverySourceOutput } from "@notation/blueprints-aws-cloudwatch-logs";
import { tagsValue } from "src/resources/tags";
import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { tagMap, type Tags } from "src/resources/utils/tags";
import { readTags, writeTags } from "./shared";

export type CloudWatchLogsDeliverySourceKey = { DeliverySourceName: string };

export type CloudWatchLogsDeliverySourceUpdateParams = {
  DeliverySourceConfiguration?: Record<string, string>;
  Tags?: Tags;
};

export type CloudWatchLogsDeliverySourceCreateParams =
  CloudWatchLogsDeliverySourceKey &
    CloudWatchLogsDeliverySourceUpdateParams & {
      ResourceArn: string;
      LogType: string;
    };

export type CloudWatchLogsDeliverySourceSchema = {
  Key: CloudWatchLogsDeliverySourceKey;
  CreateParams: CloudWatchLogsDeliverySourceCreateParams;
  UpdateParams: CloudWatchLogsDeliverySourceUpdateParams;
  ReadResult: { Arn: string };
};

const NAME = "CloudWatchLogsDeliverySource";

const cloudWatchLogsDeliverySource =
  resource<CloudWatchLogsDeliverySourceSchema>({
    type: "aws/cloudwatch-logs/CloudWatchLogsDeliverySource",
    provider: "@notation/aws/resources",
    deletes: false,
    // PutDeliverySource changes a source with the name, whoever made it.
    requireCreateResult: true,
  });

const cloudWatchLogsDeliverySourceSchema =
  cloudWatchLogsDeliverySource.defineSchema({
    /** Unique in the account and region. */
    DeliverySourceName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.string(),
        v.regex(/^[\w-]{1,60}$/, "Expected 1 to 60 letters, digits and _ -"),
      ),
    },
    /** The ARN of the AWS resource that sends the logs. */
    ResourceArn: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
    /** The logs to send, such as `ACCESS_LOGS`. It depends on the service. */
    LogType: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
    /** Settings that some services have. */
    DeliverySourceConfiguration: {
      propertyType: "param",
      presence: "optional",
      value: v.record(v.string(), v.string()),
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      value: tagsValue,
      default: {},
    },
    /** The ARN of the delivery source itself. */
    Arn: {
      propertyType: "computed",
      presence: "required",
      value: v.string(),
    },
  } as const);

/**
 * An AWS resource and the type of logs that it sends. AWS accepts one source for
 * each resource and type. Deploy reads the source before it creates it, and
 * refuses one that exists. If someone else creates it between the read and the
 * create, AWS refuses another resource or type, and deploy otherwise takes the
 * source over.
 *
 * Follows the blueprints `aws/cloudwatch-logs/delivery-source` at version 1.0.0
 * and `aws/cloudwatch-logs/log-group` at version 1.3.0, except that AWS refuses
 * to change the resource and the type.
 */
export const CloudWatchLogsDeliverySource =
  cloudWatchLogsDeliverySourceSchema.defineOperations({
    create: async (params) => {
      if (await orMissing(getSource(params.DeliverySourceName))) {
        throw new Error(
          `A CloudWatch Logs delivery source named ${params.DeliverySourceName} already exists, and Notation can't confirm that this deployment created it. Choose another name. If an earlier deploy was interrupted and made this source, delete it and deploy again.`,
        );
      }
      try {
        await cloudWatchLogsClient().putDeliverySource({
          ...putRequest(params),
          tags: tagMap(params.Tags),
        });
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    // Deploy refuses a difference in the type, which means that someone else made
    // the source again. AWS returns a list of resources, so that is left out.
    read: async ({ DeliverySourceName }) => {
      const live = await getSource(DeliverySourceName);
      return {
        DeliverySourceName,
        LogType: live.logType,
        DeliverySourceConfiguration: live.deliverySourceConfiguration,
        Tags: await readTags(NAME, live.arn),
        Arn: live.arn,
      };
    },

    update: async ({ DeliverySourceName }, patch, params) => {
      if ("DeliverySourceConfiguration" in patch) {
        await change(() =>
          cloudWatchLogsClient().putDeliverySource(
            putRequest({ ...params, DeliverySourceName }),
          ),
        );
      }
      const { arn } = await getSource(DeliverySourceName);
      await writeTags(arn, await readTags(NAME, arn), params.Tags);
    },

    delete: ({ DeliverySourceName }) =>
      remove(() =>
        cloudWatchLogsClient().deleteDeliverySource({
          name: DeliverySourceName,
        }),
      ),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "AWS can't change the DeliverySourceName, ResourceArn or LogType of a delivery source, and replacing it would stop its deliveries. To send other logs, declare another source with its own ID and name, and a delivery for it. To change only the name, first remove this source and its deliveries and deploy, because AWS accepts one source for each resource and log type. No logs are delivered in between."
        : undefined,
  });

export type CloudWatchLogsDeliverySourceInstance = InstanceType<
  typeof CloudWatchLogsDeliverySource
>;

const putRequest = (params: CloudWatchLogsDeliverySourceCreateParams) => ({
  name: params.DeliverySourceName,
  resourceArn: params.ResourceArn,
  logType: params.LogType,
  deliverySourceConfiguration: params.DeliverySourceConfiguration,
});

/** Throws the error for a missing resource without the source. */
const getSource = async (
  name: string,
): Promise<GetDeliverySourceOutput["deliverySource"]> =>
  (
    await readOrMissing(NAME, () =>
      cloudWatchLogsClient().getDeliverySource({ name }),
    )
  ).deliverySource;
