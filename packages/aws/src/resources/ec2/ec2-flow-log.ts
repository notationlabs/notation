// Checking level: standard
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import { resource } from "@notation/resource";
import { refuseReplace } from "src/resources/ec2/changes";
import { ec2Client } from "src/resources/ec2/client";
import {
  createError,
  readOne,
  remove,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagSpecifications, tagsOfList } from "src/resources/utils/tags";

const values = (
  await optionalPackage(
    "ec2",
    () => import("@notation/blueprints-aws-ec2/flow-log"),
  )
).values;

export type EC2FlowLogUpdateParams = { Tags?: Record<string, string> };

export type EC2FlowLogCreateParams = EC2FlowLogUpdateParams & {
  ResourceId: string;
  ResourceType: (typeof values)["ResourceType"][number];
  TrafficType?: (typeof values)["TrafficType"][number];
  LogDestinationType?: (typeof values)["LogDestinationType"][number];
  LogDestination?: string;
  LogGroupName?: string;
  LogFormat?: string;
  MaxAggregationInterval?: 60 | 600;
  DestinationOptions?: v.InferOutput<typeof destinationOptions>;
  TagFieldSpecifications?: v.InferOutput<typeof tagFieldSpecifications>;
  DeliverLogsPermissionArn?: string;
  DeliverCrossAccountRole?: string;
};

export type EC2FlowLogSchema = {
  Key: { FlowLogId: string };
  CreateParams: EC2FlowLogCreateParams;
  UpdateParams: EC2FlowLogUpdateParams;
  ReadResult: { DeliverLogsStatus?: string; DeliverLogsErrorMessage?: string };
};

const ec2FlowLog = resource<EC2FlowLogSchema>({
  type: "aws/ec2/EC2FlowLog",
  provider: "@notation/aws/resources/ec2",
  // The records stay at their destination.
  deletes: false,
  readLagsCreate: true,
});

const destinationOptions = v.strictObject({
  FileFormat: v.optional(v.picklist(values["DestinationOptions.FileFormat"])),
  HiveCompatiblePartitions: v.optional(v.boolean()),
  PerHourPartition: v.optional(v.boolean()),
});

const tagFieldSpecifications = v.pipe(
  v.array(
    v.strictObject({
      ResourceType: v.picklist(values["TagFieldSpecifications[].ResourceType"]),
      TagKeys: v.pipe(
        v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(128))),
        v.minLength(1),
        v.maxLength(2),
      ),
    }),
  ),
  v.minLength(1),
  v.maxLength(3),
);

const fixed = {
  propertyType: "param",
  presence: "optional",
  immutable: true,
} as const;

const ec2FlowLogSchema = ec2FlowLog.defineSchema({
  FlowLogId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The VPC, subnet, network interface or other resource to record. */
  ResourceId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  ResourceType: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.ResourceType),
  },
  /** Transit gateways have no `TrafficType`. */
  TrafficType: { ...fixed, value: v.picklist(values.TrafficType) },
  LogDestinationType: {
    ...fixed,
    value: v.picklist(values.LogDestinationType),
  },
  /** The ARN of the log group, bucket or Firehose stream. */
  LogDestination: { ...fixed, value: v.string() },
  LogGroupName: { ...fixed, value: v.string() },
  /** The fields of a record, such as `${srcaddr} ${dstaddr}`. */
  LogFormat: { ...fixed, value: v.string() },
  /** The seconds that one record covers at most. */
  MaxAggregationInterval: { ...fixed, value: v.picklist([60, 600]) },
  DestinationOptions: { ...fixed, value: destinationOptions },
  TagFieldSpecifications: { ...fixed, value: tagFieldSpecifications },
  /** The role that writes to CloudWatch Logs. */
  DeliverLogsPermissionArn: { ...fixed, value: v.string() },
  DeliverCrossAccountRole: { ...fixed, value: v.string() },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
  /** `FAILED` if EC2 can't write to the destination. */
  DeliverLogsStatus: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  DeliverLogsErrorMessage: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * Records the traffic of a VPC, subnet or network interface. Delete stops the
 * recording and keeps the records.
 *
 * Follows the blueprint `aws/ec2/flow-log` at version 1.1.0.
 */
export const EC2FlowLog = ec2FlowLogSchema.defineOperations({
  create: async ({ ResourceId, Tags, ...params }, context) => {
    try {
      // The call takes several resources, and succeeds even if it fails for
      // each of them.
      const { FlowLogIds, Unsuccessful } = await ec2Client().createFlowLogs({
        ...params,
        ResourceIds: [ResourceId],
        TagSpecifications: tagSpecifications(Tags, "vpc-flow-log"),
      });
      const failure = Unsuccessful?.[0]?.Error;
      if (failure?.Code === "FlowLogAlreadyExists") {
        throw new Error(existsMessage(ResourceId));
      }
      if (failure) {
        throw new Error(
          `EC2 couldn't create a flow log for ${ResourceId}: ${failure.Message} (${failure.Code}).`,
        );
      }
      const FlowLogId = FlowLogIds?.[0];
      if (!FlowLogId) {
        throw new Error(
          `EC2 returned no ID for the flow log of ${ResourceId}. Check its flow logs before you deploy again.`,
        );
      }
      return { FlowLogId };
    } catch (error) {
      if (matchError(error)?.kind === "already exists") {
        throw new Error(existsMessage(ResourceId), { cause: error });
      }
      throw createError(error, context);
    }
  },

  // The fixed fields are left out, because EC2 can't change them.
  read: async (key) => {
    const flowLog = await describe(key.FlowLogId);
    return {
      ...key,
      Tags: tagsOfList(flowLog.Tags, "Key", "Value"),
      DeliverLogsStatus: flowLog.DeliverLogsStatus,
      DeliverLogsErrorMessage: flowLog.DeliverLogsErrorMessage,
    };
  },

  update: async (key, _patch, params) => {
    const { Tags } = await describe(key.FlowLogId);
    const current = tagsOfList(Tags, "Key", "Value");
    await setTags(key.FlowLogId, current, params.Tags ?? {});
  },

  delete: ({ FlowLogId }) =>
    remove(async () => {
      const { Unsuccessful } = await ec2Client().deleteFlowLogs({
        FlowLogIds: [FlowLogId],
      });
      const failure = Unsuccessful?.[0]?.Error;
      if (failure && failure.Code !== "InvalidFlowLogId.NotFound") {
        throw new Error(
          `EC2 couldn't delete ${FlowLogId}: ${failure.Message} (${failure.Code}).`,
        );
      }
    }),

  rejectChange: refuseReplace(
    "Replacing this flow log would leave the traffic unrecorded until the new one exists. Declare another flow log with its own ID, then remove this one.",
  ),
});

export type EC2FlowLogInstance = InstanceType<typeof EC2FlowLog>;

const existsMessage = (id: string) =>
  `${id} already has a flow log with the same settings, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the flow log. Check it in EC2, and delete it only if it is yours.`;

const describe = (FlowLogId: string) =>
  readOne("The flow log", async () => {
    const { FlowLogs } = await ec2Client().describeFlowLogs({
      FlowLogIds: [FlowLogId],
    });
    return FlowLogs;
  });
