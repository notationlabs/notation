import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { snsClient, sqsClient } from "src/resources/utils/aws-clients";

type Params = {
  QueueUrl: string;
  QueueArn: string;
  TopicArn: string;
  BucketArn: string;
};

const param = {
  propertyType: "param",
  presence: "required",
  immutable: true,
  value: v.string(),
} as const;

/**
 * Lets a bucket send its events to a queue and a topic. No resource of this
 * package sets these policies.
 */
export const TestEventPolicy = resource<{
  Key: { QueueUrl: string };
  CreateParams: Params;
  UpdateParams: {};
  ReadResult: {};
}>({
  type: "aws/s3/TestEventPolicy",
  provider: "@notation/aws/resources",
  deletes: false,
})
  .defineSchema({
    QueueUrl: { ...param, primaryKey: true },
    QueueArn: param,
    TopicArn: param,
    BucketArn: param,
  } as const)
  .defineOperations({
    create: async ({ QueueUrl, QueueArn, TopicArn, BucketArn }) => {
      const policy = (Action: string, Resource: string) =>
        JSON.stringify({
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Principal: { Service: "s3.amazonaws.com" },
              Action,
              Resource,
              Condition: { ArnLike: { "aws:SourceArn": BucketArn } },
            },
          ],
        });
      await snsClient().setTopicAttributes({
        TopicArn,
        AttributeName: "Policy",
        AttributeValue: policy("sns:Publish", TopicArn),
      });
      await sqsClient().setQueueAttributes({
        QueueUrl,
        Attributes: { Policy: policy("sqs:SendMessage", QueueArn) },
      });
    },
    read: async ({ QueueUrl }) => {
      let Policy;
      try {
        const { Attributes } = await sqsClient().getQueueAttributes({
          QueueUrl,
          AttributeNames: ["Policy"],
        });
        Policy = Attributes?.Policy;
      } catch (error) {
        if (matchError(error)?.kind !== "not found") throw error;
      }
      if (!Policy) throw new ResourceNotFoundError("The policy was not found");
      return { QueueUrl };
    },
    // The policy of the topic stays until the test deletes the topic.
    delete: async ({ QueueUrl }) => {
      await sqsClient().setQueueAttributes({
        QueueUrl,
        Attributes: { Policy: "" },
      });
    },
  });
