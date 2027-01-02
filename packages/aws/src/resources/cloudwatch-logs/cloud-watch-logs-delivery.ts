// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  DescribeDeliveriesOutput,
  GetDeliveryOutput,
} from "@notation/blueprints-aws-cloudwatch-logs";
import { tagsValue } from "src/resources/tags";
import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import { change, readOrMissing, remove } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { removedMember } from "src/resources/utils/removed-member";
import { tagMap, type Tags } from "src/resources/utils/tags";
import { CloudWatchLogsDeliveryDestination } from "./cloud-watch-logs-delivery-destination";
import { CloudWatchLogsDeliverySource } from "./cloud-watch-logs-delivery-source";
import { readTags, writeTags } from "./shared";

export type CloudWatchLogsDeliveryS3Configuration = {
  suffixPath?: string;
  enableHiveCompatiblePath?: boolean;
};

export type CloudWatchLogsDeliveryUpdateParams = {
  RecordFields?: string[];
  FieldDelimiter?: string;
  S3DeliveryConfiguration?: CloudWatchLogsDeliveryS3Configuration;
  Tags?: Tags;
};

export type CloudWatchLogsDeliveryCreateParams =
  CloudWatchLogsDeliveryUpdateParams & {
    DeliverySourceName: string;
    DeliveryDestinationArn: string;
  };

export type CloudWatchLogsDeliverySchema = {
  Key: { DeliveryId: string };
  CreateParams: CloudWatchLogsDeliveryCreateParams;
  UpdateParams: CloudWatchLogsDeliveryUpdateParams;
  ReadResult: { Arn: string };
};

const NAME = "CloudWatchLogsDelivery";

const cloudWatchLogsDelivery = resource<CloudWatchLogsDeliverySchema>({
  type: "aws/cloudwatch-logs/CloudWatchLogsDelivery",
  provider: "@notation/aws/resources",
  deletes: false,
  // The blueprint doesn't say how soon a read finds a new delivery.
  readLagsCreate: true,
  // AWS deletes neither of them while a delivery uses it.
  blocksDeleteOf: [
    CloudWatchLogsDeliverySource.type,
    CloudWatchLogsDeliveryDestination.type,
  ],
});

const fixedMessage = (name: string) =>
  `CloudWatch Logs can't change ${name} of a delivery. Set it back. To deliver somewhere else, declare another delivery with its own ID, and then remove this one.`;

const cloudWatchLogsDeliverySchema = cloudWatchLogsDelivery.defineSchema({
  DeliveryId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  DeliverySourceName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(/^[\w-]{1,60}$/, "Expected 1 to 60 letters, digits and _ -"),
    ),
    rejectReplace: () => fixedMessage("DeliverySourceName"),
  },
  DeliveryDestinationArn: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.startsWith("arn:", "Expected the ARN of a delivery destination"),
    ),
    rejectReplace: () => fixedMessage("DeliveryDestinationArn"),
  },
  /** The fields of each record, in order, with all that the source requires. */
  RecordFields: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(64))),
      v.minLength(1),
      v.maxLength(128),
    ),
  },
  /** What separates the fields in the formats Plain, W3C and Raw. */
  FieldDelimiter: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(5)),
  },
  /** Only for a destination that is an S3 bucket. */
  S3DeliveryConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({
      /** The path of the objects, which can have variables. */
      suffixPath: v.optional(
        v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
      ),
      enableHiveCompatiblePath: v.optional(v.boolean()),
    }),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
  Arn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

const SETTINGS = [
  "RecordFields",
  "FieldDelimiter",
  "S3DeliveryConfiguration",
] as const;

/**
 * Connects a delivery source to a delivery destination, after which the logs
 * flow. Create fails when the two are already connected, and deploy doesn't take
 * that delivery over.
 *
 * Follows the blueprints `aws/cloudwatch-logs/delivery` at version 1.0.0 and
 * `aws/cloudwatch-logs/log-group` at version 1.3.0.
 */
export const CloudWatchLogsDelivery =
  cloudWatchLogsDeliverySchema.defineOperations({
    create: async (params) => {
      if (await findDelivery(params)) throw takenError(params);
      const logs = cloudWatchLogsClient();
      let id: string | undefined;
      try {
        const { delivery } = await logs.createDelivery({
          deliverySourceName: params.DeliverySourceName,
          deliveryDestinationArn: params.DeliveryDestinationArn,
          recordFields: params.RecordFields,
          fieldDelimiter: params.FieldDelimiter,
          s3DeliveryConfiguration: params.S3DeliveryConfiguration,
          tags: tagMap(params.Tags),
        });
        id = delivery?.id;
      } catch (error) {
        const known = matchError(error, logs.createDelivery);
        if (known?.code === "ConflictException") {
          throw takenError(params, error);
        }
        throw mapToStandardCreateError(error, { known });
      }
      if (!id) {
        throw new Error(
          `CloudWatch Logs returned no ID for the delivery of ${params.DeliverySourceName}. Check the deliveries of the source before you deploy again.`,
        );
      }
      return { DeliveryId: id };
    },

    // The params that can't change are left out.
    read: async ({ DeliveryId }, _context, params) => {
      const live = await getDelivery(DeliveryId);
      const isManaged = (name: (typeof SETTINGS)[number]) =>
        !params || params[name] !== undefined;
      return {
        DeliveryId,
        Arn: live.arn,
        ...(isManaged("RecordFields") && {
          RecordFields: live.recordFields ?? [],
        }),
        ...(isManaged("FieldDelimiter") && {
          FieldDelimiter: live.fieldDelimiter ?? "",
        }),
        ...(isManaged("S3DeliveryConfiguration") && {
          S3DeliveryConfiguration: observedS3(
            live.s3DeliveryConfiguration,
            params?.S3DeliveryConfiguration,
          ),
        }),
        Tags: await readTags(NAME, live.arn),
      };
    },

    update: async ({ DeliveryId }, patch, params) => {
      if (SETTINGS.some((name) => name in patch)) {
        const live = await getDelivery(DeliveryId);
        const s3 = params.S3DeliveryConfiguration;
        await change(() =>
          cloudWatchLogsClient().updateDeliveryConfiguration({
            id: DeliveryId,
            // The blueprint doesn't say what happens to a setting that the
            // request leaves out, so this also sends what someone else set.
            recordFields:
              params.RecordFields ??
              (live.recordFields?.length ? live.recordFields : undefined),
            fieldDelimiter:
              params.FieldDelimiter ?? (live.fieldDelimiter || undefined),
            // AWS refuses S3 settings for other destinations. The live path
            // is left out, because AWS can have put a prefix before it.
            s3DeliveryConfiguration: s3 && {
              enableHiveCompatiblePath:
                live.s3DeliveryConfiguration?.enableHiveCompatiblePath,
              ...s3,
            },
          }),
        );
      }
      // The update might have removed the tags.
      const { arn } = await getDelivery(DeliveryId);
      await writeTags(arn, await readTags(NAME, arn), params.Tags);
    },

    delete: ({ DeliveryId }) =>
      remove(() => cloudWatchLogsClient().deleteDelivery({ id: DeliveryId })),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing this CloudWatchLogsDelivery would stop the logs until the new one exists, and AWS doesn't deliver the logs of that time later.";
      }
      if (!desired) return undefined;
      for (const name of SETTINGS) {
        const removed = removedMember(previous[name], desired[name], name);
        if (removed !== undefined) {
          return `AWS doesn't document how to remove ${removed} from a delivery. Set it to the value that you want instead. To go back to the default of AWS, remove this resource and deploy, then declare it again. No logs are delivered in between.`;
        }
      }
      return undefined;
    },
  });

export type CloudWatchLogsDeliveryInstance = InstanceType<
  typeof CloudWatchLogsDelivery
>;

type Delivery = GetDeliveryOutput["delivery"];
type Pair = Pick<
  CloudWatchLogsDeliveryCreateParams,
  "DeliverySourceName" | "DeliveryDestinationArn"
>;

const takenError = (pair: Pair, cause?: unknown) =>
  new Error(
    `The delivery source ${pair.DeliverySourceName} is already connected to ${pair.DeliveryDestinationArn}, and Notation can't confirm that this deployment created the delivery. If you changed the ID of the resource in your code, change it back. If an earlier deploy was interrupted and made this delivery, delete it and deploy again.${cause instanceof Error ? ` CloudWatch Logs answered: ${cause.message}` : ""}`,
    { cause },
  );

/**
 * Returns the S3 settings that config sets. For some sources, AWS puts a prefix
 * such as `AWSLogs/123456789012/CloudFront/` before the path. That isn't a
 * change.
 */
function observedS3(
  live: CloudWatchLogsDeliveryS3Configuration = {},
  sent: CloudWatchLogsDeliveryS3Configuration | undefined,
): CloudWatchLogsDeliveryS3Configuration {
  if (!sent) return live;
  const { suffixPath, enableHiveCompatiblePath } = sent;
  const samePath =
    suffixPath !== undefined &&
    (live.suffixPath === suffixPath ||
      live.suffixPath?.endsWith(`/${suffixPath.replace(/^\//, "")}`));
  return {
    ...(suffixPath !== undefined && {
      suffixPath: samePath ? suffixPath : live.suffixPath,
    }),
    ...(enableHiveCompatiblePath !== undefined && {
      enableHiveCompatiblePath: live.enableHiveCompatiblePath ?? false,
    }),
  };
}

/** Throws the error for a missing resource without the delivery. */
const getDelivery = async (id: string): Promise<Delivery> =>
  (await readOrMissing(NAME, () => cloudWatchLogsClient().getDelivery({ id })))
    .delivery;

/** Looks through the deliveries of the source for one to the destination. */
async function findDelivery(
  pair: Pair,
): Promise<DescribeDeliveriesOutput["deliveries"][number] | undefined> {
  let nextToken: string | undefined;
  try {
    do {
      const page = await cloudWatchLogsClient().describeDeliveries({
        deliverySourceNames: [pair.DeliverySourceName],
        nextToken,
      });
      const found = page.deliveries?.find(
        (entry) =>
          entry.deliverySourceName === pair.DeliverySourceName &&
          entry.deliveryDestinationArn === pair.DeliveryDestinationArn,
      );
      if (found) return found;
      nextToken = page.nextToken || undefined;
    } while (nextToken);
  } catch (error) {
    throw mapToStandardError(error);
  }
  return undefined;
}
