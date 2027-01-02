import * as v from "valibot";
import { AmazonDataFirehose } from "@notation/blueprints-aws-firehose";
import { matchError } from "@notation/blueprints-core";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { region } from "./e2e";

const firehose = new AmazonDataFirehose({ region });

/**
 * A stream that waits for records, which costs nothing. No resource of this
 * package makes one.
 */
export const TestDeliveryStream = resource<{
  Key: { Name: string };
  CreateParams: { Name: string; BucketArn: string; RoleArn: string };
  UpdateParams: {};
  ReadResult: { Arn: string };
}>({
  type: "aws/firehose/TestDeliveryStream",
  provider: "@notation/aws/resources/firehose",
  deletes: false,
})
  .defineSchema({
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.string(),
    },
    BucketArn: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
    RoleArn: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
    Arn: {
      propertyType: "computed",
      presence: "required",
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async ({ Name, BucketArn, RoleArn }) => {
      try {
        await firehose.createDeliveryStream({
          DeliveryStreamName: Name,
          DeliveryStreamType: "DirectPut",
          ExtendedS3DestinationConfiguration: {
            RoleARN: RoleArn,
            BucketARN: BucketArn,
          },
        });
      } catch (error) {
        // A new role doesn't work at once.
        if (/unable to assume role/.test(String(error))) throw pending("role");
        throw error;
      }
    },
    read: async ({ Name }) => {
      let answer;
      try {
        answer = await firehose.describeDeliveryStream({
          DeliveryStreamName: Name,
        });
      } catch (error) {
        if (matchError(error)?.kind !== "not found") throw error;
        throw new ResourceNotFoundError("The stream was not found");
      }
      const { DeliveryStreamStatus, DeliveryStreamARN } =
        answer.DeliveryStreamDescription;
      if (DeliveryStreamStatus !== "ACTIVE") throw pending("stream");
      return { Name, Arn: DeliveryStreamARN };
    },
    delete: async ({ Name }) => {
      try {
        await firehose.deleteDeliveryStream({ DeliveryStreamName: Name });
      } catch (error) {
        if (matchError(error)?.kind !== "not found") throw error;
      }
    },
  });

const pending = (what: string) =>
  new ResourceOperationPendingError(`Waiting for the ${what}`, {
    retryAfterMs: 2_000,
  });
