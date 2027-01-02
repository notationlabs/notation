// Checking level: standard
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  DescribeStreamConsumerInput,
  DescribeStreamConsumerOutput,
} from "@notation/blueprints-aws-kinesis";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { tagMap, type Tags } from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { kinesisClient } from "./client";
import { KinesisStream } from "./kinesis-stream";
import { readTags, writeTags } from "./tags";

export type KinesisStreamConsumerKey = { ConsumerARN: string };

export type KinesisStreamConsumerUpdateParams = { Tags?: Tags };

export type KinesisStreamConsumerCreateParams =
  KinesisStreamConsumerUpdateParams & {
    StreamARN: string;
    ConsumerName: string;
  };

export type KinesisStreamConsumerSchema = {
  Key: KinesisStreamConsumerKey;
  CreateParams: KinesisStreamConsumerCreateParams;
  UpdateParams: KinesisStreamConsumerUpdateParams;
  ReadResult: {};
};

const kinesisStreamConsumer = resource<KinesisStreamConsumerSchema>({
  type: "aws/kinesis/KinesisStreamConsumer",
  provider: "@notation/aws/resources/kinesis",
  deletes: false,
  // The blueprint doesn't say how soon a read finds a new consumer.
  readLagsCreate: true,
  // Kinesis refuses to delete a stream that still has consumers.
  blocksDeleteOf: [KinesisStream.type],
});

const kinesisStreamConsumerSchema = kinesisStreamConsumer.defineSchema({
  /** A new registration with the same name gets another ARN. */
  ConsumerARN: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The data stream to read from. */
  StreamARN: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^arn:aws[^:]*:kinesis:[^:]*:\d{12}:stream\/[^\s/]+$/,
        "Expected the ARN of a Kinesis data stream",
      ),
    ),
  },
  /** Unique in the stream. */
  ConsumerName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9_.-]{1,128}$/,
        "Expected 1 to 128 letters, digits and _ . -",
      ),
    ),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.record(v.string(), v.string()),
      v.maxEntries(50, "Expected at most 50 tags"),
    ),
    default: {},
  },
} as const);

/**
 * A consumer with enhanced fan-out, which gets its own throughput of a Kinesis
 * data stream. Create fails when the stream has a consumer with the name, and
 * deploy doesn't take it over.
 *
 * Follows the blueprints `aws/kinesis/stream-consumer` at version 1.0.0 and
 * `aws/kinesis/resource-tags` at version 1.0.0.
 */
export const KinesisStreamConsumer =
  kinesisStreamConsumerSchema.defineOperations({
    create: async (params) => {
      const { StreamARN, ConsumerName } = params;
      if (await findConsumer({ StreamARN, ConsumerName })) {
        throw new Error(takenMessage(params));
      }
      const kinesis = kinesisClient();
      try {
        const { Consumer } = await kinesis.registerStreamConsumer({
          StreamARN,
          ConsumerName,
          Tags: tagMap(params.Tags),
        });
        if (!Consumer?.ConsumerARN) {
          throw new Error(
            `Kinesis returned no ARN for the consumer ${ConsumerName}. Check the consumers of the stream before you deploy again.`,
          );
        }
        return { ConsumerARN: Consumer.ConsumerARN };
      } catch (error) {
        const known = matchError(error, kinesis.registerStreamConsumer);
        // The name was free a moment ago. The SDK sends the request again when
        // an answer is lost, so this deploy may have made the consumer.
        if (known?.code === "ResourceInUseException") {
          throw new ResourceCreationUnknownError(
            `${takenMessage(params)} Kinesis says: ${(error as Error).message}`,
            { cause: error },
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    // The params that can't change are left out.
    read: async ({ ConsumerARN }, context) => {
      const live = await findConsumer({ ConsumerARN });
      if (!live) {
        throw new ResourceNotFoundError("KinesisStreamConsumer was not found");
      }
      checkState(
        `the consumer ${live.ConsumerName}`,
        live.ConsumerStatus,
        { changing: ["CREATING", "DELETING"], failed: [] },
        context,
      );
      return { ConsumerARN, Tags: await readTags(ConsumerARN) };
    },

    update: async ({ ConsumerARN }, _patch, params) => {
      await writeTags(ConsumerARN, params.Tags ?? {});
    },

    // The stream can't be deleted, nor the name used again, until the consumer
    // is gone.
    delete: async ({ ConsumerARN }, _state, context) =>
      keepContext(context, async () => {
        const live = await findConsumer({ ConsumerARN });
        if (!live) return;
        const reason = `Kinesis to deregister the consumer ${live.ConsumerName}`;
        if (live.ConsumerStatus === "DELETING" || context?.deleting) {
          throw waiting(reason, context);
        }
        const kinesis = kinesisClient();
        try {
          await kinesis.deregisterStreamConsumer({ ConsumerARN });
        } catch (error) {
          const known = matchError(error, kinesis.deregisterStreamConsumer);
          if (known?.kind === "not found") return;
          // Kinesis takes 5 of these calls a second for each stream.
          if (known?.code === "LimitExceededException") {
            throw waiting(`the rate limit of ${reason}`, context);
          }
          throw mapToStandardError(error, { known });
        }
        throw waiting(reason, context, { deleting: true });
      }),

    // The ARN is unknown in a plan that creates a deleted stream again. The
    // consumer is then gone too.
    rejectChange: (_previous, desired, { replace }) =>
      replace && !isUnknownAfterApply(desired?.StreamARN)
        ? "Replacing this KinesisStreamConsumer would stop the program that reads with it. Declare another one with its own ID and name, move the program to it, then remove this one."
        : undefined,
  });

export type KinesisStreamConsumerInstance = InstanceType<
  typeof KinesisStreamConsumer
>;

const takenMessage = (params: KinesisStreamConsumerCreateParams) =>
  `The stream ${params.StreamARN} already has a consumer named ${params.ConsumerName}, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have registered the consumer. Deregister it and deploy again only if it is yours and no app reads with it. Otherwise choose another name.`;

/** Returns undefined if the consumer or its stream doesn't exist. */
async function findConsumer(
  input: DescribeStreamConsumerInput,
): Promise<DescribeStreamConsumerOutput["ConsumerDescription"] | undefined> {
  const kinesis = kinesisClient();
  try {
    return (await kinesis.describeStreamConsumer(input)).ConsumerDescription;
  } catch (error) {
    const known = matchError(error, kinesis.describeStreamConsumer);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}
