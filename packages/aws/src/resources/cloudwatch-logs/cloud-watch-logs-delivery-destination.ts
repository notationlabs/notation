// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetDeliveryDestinationOutput } from "@notation/blueprints-aws-cloudwatch-logs";
import { values } from "@notation/blueprints-aws-cloudwatch-logs/delivery-destination";
import { tagsValue } from "src/resources/tags";
import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { settingsToSend } from "src/resources/utils/settings";
import { tagMap, type Tags } from "src/resources/utils/tags";
import { readTags, writeTags } from "./shared";

export type CloudWatchLogsDeliveryDestinationKey = {
  DeliveryDestinationName: string;
};

export type CloudWatchLogsDeliveryDestinationUpdateParams = {
  DeliveryDestinationConfiguration?: { destinationResourceArn: string };
  RoleArn?: string;
  Tags?: Tags;
};

export type CloudWatchLogsDeliveryDestinationCreateParams =
  CloudWatchLogsDeliveryDestinationKey &
    CloudWatchLogsDeliveryDestinationUpdateParams & {
      OutputFormat?: (typeof values.outputFormat)[number];
      DeliveryDestinationType?: (typeof values.deliveryDestinationType)[number];
    };

export type CloudWatchLogsDeliveryDestinationSchema = {
  Key: CloudWatchLogsDeliveryDestinationKey;
  CreateParams: CloudWatchLogsDeliveryDestinationCreateParams;
  UpdateParams: CloudWatchLogsDeliveryDestinationUpdateParams;
  ReadResult: { Arn: string };
};

const NAME = "CloudWatchLogsDeliveryDestination";

const cloudWatchLogsDeliveryDestination =
  resource<CloudWatchLogsDeliveryDestinationSchema>({
    type: "aws/cloudwatch-logs/CloudWatchLogsDeliveryDestination",
    provider: "@notation/aws/resources",
    deletes: false,
    // PutDeliveryDestination changes a destination with the name, whoever made
    // it.
    requireCreateResult: true,
  });

const cloudWatchLogsDeliveryDestinationSchema =
  cloudWatchLogsDeliveryDestination.defineSchema({
    /** Unique in the account and region. */
    DeliveryDestinationName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.string(),
        v.regex(/^[\w-]{1,60}$/, "Expected 1 to 60 letters, digits and _ -"),
      ),
    },
    /** The format of the logs. Without it, AWS uses that of the source. */
    OutputFormat: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.picklist(values.outputFormat),
    },
    /** What gets the logs. Leave it out for X-Ray. */
    DeliveryDestinationConfiguration: {
      propertyType: "param",
      presence: "optional",
      value: v.strictObject({
        /**
         * The ARN of a bucket, a log group or a Firehose stream. It can change to
         * another one of the same type.
         */
        destinationResourceArn: v.string(),
      }),
    },
    /** Without it, AWS takes the type from the ARN. X-Ray needs it. */
    DeliveryDestinationType: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.picklist(values.deliveryDestinationType),
    },
    /** The role that CloudWatch Logs uses to write to X-Ray. */
    RoleArn: {
      propertyType: "param",
      presence: "optional",
      value: v.string(),
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      value: tagsValue,
      default: {},
    },
    /** What a `CloudWatchLogsDelivery` takes. */
    Arn: {
      propertyType: "computed",
      presence: "required",
      value: v.string(),
    },
  } as const);

/**
 * Where logs or traces go, and their format. Deploy reads the destination before
 * it creates it, and refuses one that exists. If someone else creates it between
 * the read and the create, deploy overwrites it or takes it over.
 *
 * Follows the blueprints `aws/cloudwatch-logs/delivery-destination` at version
 * 1.0.0 and `aws/cloudwatch-logs/log-group` at version 1.3.0, except that AWS
 * refuses to change the format and the type.
 */
export const CloudWatchLogsDeliveryDestination =
  cloudWatchLogsDeliveryDestinationSchema.defineOperations({
    create: async (params) => {
      if (await orMissing(getDestination(params.DeliveryDestinationName))) {
        throw new Error(
          `A CloudWatch Logs delivery destination named ${params.DeliveryDestinationName} already exists, and Notation can't confirm that this deployment created it. Choose another name. If an earlier deploy was interrupted and made this destination, delete it and deploy again.`,
        );
      }
      try {
        await cloudWatchLogsClient().putDeliveryDestination({
          ...putRequest(params),
          tags: tagMap(params.Tags),
        });
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    // Deploy refuses a difference in the format or the type, which means that
    // someone else made the destination again.
    read: async ({ DeliveryDestinationName }) => {
      const live = await getDestination(DeliveryDestinationName);
      return {
        DeliveryDestinationName,
        OutputFormat: live.outputFormat,
        DeliveryDestinationType: live.deliveryDestinationType,
        ...settingsOf(live),
        Tags: await readTags(NAME, live.arn),
        Arn: live.arn,
      };
    },

    update: async ({ DeliveryDestinationName }, patch, params) => {
      if ("DeliveryDestinationConfiguration" in patch || "RoleArn" in patch) {
        const live = await getDestination(DeliveryDestinationName);
        // A put removes what it leaves out, so this also sends what someone else
        // has set and config doesn't.
        const settings = settingsToSend(
          ["DeliveryDestinationConfiguration", "RoleArn"],
          settingsOf(live),
          patch,
          params,
        );
        await change(() =>
          cloudWatchLogsClient().putDeliveryDestination(
            putRequest({ ...params, ...settings, DeliveryDestinationName }),
          ),
        );
      }
      const { arn } = await getDestination(DeliveryDestinationName);
      await writeTags(arn, await readTags(NAME, arn), params.Tags);
    },

    delete: ({ DeliveryDestinationName }) =>
      remove(() =>
        cloudWatchLogsClient().deleteDeliveryDestination({
          name: DeliveryDestinationName,
        }),
      ),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "AWS can't change the DeliveryDestinationName, OutputFormat or DeliveryDestinationType of a delivery destination, and replacing it would stop its deliveries. Set them back, also if you only added or removed a value that AWS chose itself. To change them, declare another destination with its own ID and name, and a delivery to it. Then remove the old ones."
        : undefined,
  });

export type CloudWatchLogsDeliveryDestinationInstance = InstanceType<
  typeof CloudWatchLogsDeliveryDestination
>;

type Live = GetDeliveryDestinationOutput["deliveryDestination"];

const settingsOf = (
  live: Live,
): CloudWatchLogsDeliveryDestinationUpdateParams => ({
  DeliveryDestinationConfiguration: live.deliveryDestinationConfiguration,
  RoleArn: live.roleArn,
});

const putRequest = (params: CloudWatchLogsDeliveryDestinationCreateParams) => ({
  name: params.DeliveryDestinationName,
  outputFormat: params.OutputFormat,
  deliveryDestinationConfiguration: params.DeliveryDestinationConfiguration,
  deliveryDestinationType: params.DeliveryDestinationType,
  roleArn: params.RoleArn,
});

/** Throws the error for a missing resource without the destination. */
const getDestination = async (name: string): Promise<Live> =>
  (
    await readOrMissing(NAME, () =>
      cloudWatchLogsClient().getDeliveryDestination({ name }),
    )
  ).deliveryDestination;
