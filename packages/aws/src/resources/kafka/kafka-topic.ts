// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeTopicOutput } from "@notation/blueprints-aws-kafka";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { kafkaClient } from "./client";
import { KafkaCluster } from "./kafka-cluster";
import { clusterArn, messageOf } from "./shared";

export type KafkaTopicKey = { ClusterArn: string; TopicName: string };

export type KafkaTopicSchema = {
  Key: KafkaTopicKey;
  CreateParams: KafkaTopicKey & {
    PartitionCount: number;
    ReplicationFactor: number;
    Configs?: string;
  };
  UpdateParams: { PartitionCount: number };
  ReadResult: { TopicArn: string };
};

const kafkaTopic = resource<KafkaTopicSchema>({
  type: "aws/kafka/KafkaTopic",
  provider: "@notation/aws/resources/kafka",
  deletes: "messages",
  untested: true,
  requireCreateResult: true,
  // DescribeTopic returns data that MSK renews about every minute.
  readLagsCreate: true,
  readLag: 90,
  // The topic is lost with the cluster.
  blocksDeleteOf: [KafkaCluster.type],
});

const count = v.pipe(v.number(), v.integer(), v.minValue(1));

const fixedParam = (name: string) => () =>
  `Deploy can only set ${name} when it creates the topic, and a new topic would lose the messages in this one. Set ${name} back, and change it with Kafka's own tools if you need to.`;

/**
 * Untested. Replacement is disabled. A topic of an MSK Provisioned cluster that
 * runs Kafka 3.6.0 or later. Create fails when the cluster has a topic with the
 * name, and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/kafka/topic` at version 1.0.0.
 */
export const KafkaTopic = kafkaTopic
  .defineSchema({
    ClusterArn: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: clusterArn,
      rejectReplace: fixedParam("ClusterArn"),
    },
    TopicName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
      rejectReplace: fixedParam("TopicName"),
    },
    /** It can only grow. Messages with a key can then go to another partition. */
    PartitionCount: {
      propertyType: "param",
      presence: "required",
      value: count,
    },
    /** How many brokers have a copy of each message. */
    ReplicationFactor: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: count,
      rejectReplace: fixedParam("ReplicationFactor"),
    },
    /** The configs of the topic, as the Base64 string that MSK takes. */
    Configs: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1), v.base64()),
      rejectReplace: fixedParam("Configs"),
    },
    TopicArn: {
      propertyType: "computed",
      presence: "required",
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async (params) => {
      const { ClusterArn, TopicName } = params;
      if (await findTopic(params)) throw new Error(taken(TopicName));
      const kafka = kafkaClient();
      try {
        await kafka.createTopic({
          ClusterArn,
          TopicName,
          PartitionCount: params.PartitionCount,
          ReplicationFactor: params.ReplicationFactor,
          Configs: params.Configs,
        });
      } catch (error) {
        const known = matchError(error, kafka.createTopic);
        if (known?.kind === "already exists") {
          throw new Error(`${taken(TopicName)} ${messageOf(error)}`, {
            cause: error,
          });
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    // The replication factor and the configs can't change, so they are left out.
    read: async (key, context) => {
      const live = await readTopic(key);
      checkState(
        `the topic ${key.TopicName}`,
        live.Status,
        { changing: ["CREATING", "UPDATING", "DELETING"], failed: [] },
        context,
      );
      return {
        ClusterArn: key.ClusterArn,
        TopicName: key.TopicName,
        PartitionCount: live.PartitionCount,
        TopicArn: live.TopicArn,
      };
    },

    update: async (key, _patch, { PartitionCount }, _state, context) =>
      keepContext(context, async () => {
        const { TopicName } = key;
        const live = await readTopic(key);
        checkState(
          `the topic ${TopicName}`,
          live.Status,
          { changing: ["CREATING", "UPDATING", "DELETING"], failed: [] },
          context,
        );
        if (live.PartitionCount === PartitionCount) return;
        if (context?.sent) {
          throw waiting(`MSK to add partitions to ${TopicName}`, context);
        }
        if (live.PartitionCount > PartitionCount) {
          throw new Error(
            `The topic ${TopicName} has ${live.PartitionCount} partitions, and Kafka can't remove any. Set PartitionCount to ${live.PartitionCount}.`,
          );
        }
        const kafka = kafkaClient();
        try {
          await kafka.updateTopic({
            ClusterArn: key.ClusterArn,
            TopicName,
            PartitionCount,
          });
        } catch (error) {
          throw mapToStandardError(error, {
            known: matchError(error, kafka.updateTopic),
          });
        }
        throw waiting(`MSK to add partitions to ${TopicName}`, context, {
          sent: true,
        });
      }),

    delete: async (key, _state, context) =>
      keepContext(context, async () => {
        const { ClusterArn, TopicName } = key;
        const live = await findTopic(key);
        if (!live) return;
        if (live.Status !== "DELETING" && !context?.deleting) {
          const kafka = kafkaClient();
          try {
            await kafka.deleteTopic({ ClusterArn, TopicName });
          } catch (error) {
            const known = matchError(error, kafka.deleteTopic);
            if (known?.kind === "not found") return;
            throw mapToStandardError(error, { known });
          }
        }
        throw waiting(`MSK to delete the topic ${TopicName}`, context, {
          deleting: true,
        });
      }),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this KafkaTopic would delete its messages."
        : undefined,
  });

export type KafkaTopicInstance = InstanceType<typeof KafkaTopic>;

const taken = (name: string) =>
  `Refusing to take over an existing topic named ${name}. Choose another name, or delete the topic if it is yours and you don't need its messages.`;

/** Returns undefined when the topic or its cluster doesn't exist. */
async function findTopic({
  ClusterArn,
  TopicName,
}: KafkaTopicKey): Promise<DescribeTopicOutput | undefined> {
  const kafka = kafkaClient();
  try {
    return await kafka.describeTopic({ ClusterArn, TopicName });
  } catch (error) {
    const known = matchError(error, kafka.describeTopic);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function readTopic(key: KafkaTopicKey): Promise<DescribeTopicOutput> {
  const live = await findTopic(key);
  if (!live) throw new ResourceNotFoundError("KafkaTopic was not found");
  return live;
}
