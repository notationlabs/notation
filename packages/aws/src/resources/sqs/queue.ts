import * as v from "valibot";
import {
  resource,
  ResourceAlreadyExistsError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { type SetQueueAttributesInput } from "@notation/blueprints-aws-sqs";
import { values } from "@notation/blueprints-aws-sqs/queue";
import { sqsClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { AwsSchema } from "src/resources/utils/types";
import { nameBase } from "src/id";

/** The queue attributes that can be changed after the queue is created. */
type QueueAttributeParams = {
  /** Seconds a received message stays hidden from other consumers. */
  VisibilityTimeout?: number;
  /** Seconds the queue keeps a message. */
  MessageRetentionPeriod?: number;
  /** Seconds each message is delayed before it can be received. */
  DelaySeconds?: number;
  /** Seconds a receive call waits for a message to arrive. */
  ReceiveMessageWaitTimeSeconds?: number;
  /** The most bytes a message can hold. */
  MaximumMessageSize?: number;
  /**
   * The queue that SQS moves a message to after it has been received
   * `maxReceiveCount` times without being deleted. `""` means no dead-letter
   * queue, as in the SQS API.
   */
  RedrivePolicy?: RedrivePolicy | "";
  /**
   * The source queues that can use this queue as their dead-letter queue.
   * Without it, any queue in the account and region can. `""` means no
   * policy, as in the SQS API.
   */
  RedriveAllowPolicy?: RedriveAllowPolicy | "";
  /** FIFO only. Deduplicates messages by a hash of their body. */
  ContentBasedDeduplication?: boolean;
  /** FIFO only. Whether deduplication applies to the queue or to each message group. */
  DeduplicationScope?: "queue" | "messageGroup";
  /** FIFO only. Whether the throughput quota applies to the queue or to each message group. */
  FifoThroughputLimit?: "perQueue" | "perMessageGroupId";
};

export type RedrivePolicy = {
  deadLetterTargetArn: string;
  maxReceiveCount: number;
};

export type RedriveAllowPolicy =
  | { redrivePermission: "allowAll" | "denyAll" }
  | {
      redrivePermission: "byQueue";
      /** The ARNs of the source queues, from 1 to 10. */
      sourceQueueArns: string[];
    };

type QueueParams = QueueAttributeParams & {
  QueueName: string;
  FifoQueue?: boolean;
};

// SQS returns these attributes only for a FIFO queue, and refuses them on a
// standard queue, also with their default values.
const FIFO_ATTRIBUTES = [
  "ContentBasedDeduplication",
  "DeduplicationScope",
  "FifoThroughputLimit",
] as const;

type FifoAttribute = (typeof FIFO_ATTRIBUTES)[number];

export type QueueSchema = AwsSchema<{
  Key: { QueueUrl: string };
  CreateParams: QueueParams;
  UpdateParams: QueueAttributeParams;
  ReadResult: Required<Omit<QueueParams, FifoAttribute>> &
    Pick<QueueParams, FifoAttribute> & {
      QueueUrl: string;
      QueueArn: string;
    };
}>;

// SetQueueAttributes cannot unset an attribute, so a removed attribute is
// set to the value SQS gives a new queue. An empty RedrivePolicy removes the
// dead-letter queue, and an empty RedriveAllowPolicy removes the allow policy.
const ATTRIBUTE_DEFAULTS: Record<keyof QueueAttributeParams, string> = {
  VisibilityTimeout: "30",
  MessageRetentionPeriod: "345600",
  DelaySeconds: "0",
  ReceiveMessageWaitTimeSeconds: "0",
  MaximumMessageSize: "1048576",
  RedrivePolicy: "",
  RedriveAllowPolicy: "",
  ContentBasedDeduplication: "false",
  DeduplicationScope: "queue",
  FifoThroughputLimit: "perQueue",
};

const ATTRIBUTE_NAMES = Object.keys(
  ATTRIBUTE_DEFAULTS,
) as (keyof QueueAttributeParams)[];

const queue = resource<QueueSchema>({
  type: "aws/sqs/Queue",
  provider: "@notation/aws/resources",
  deletes: "messages",
  // SetQueueAttributes allows up to 15 minutes for a retention change.
  readLag: (field) => (field === "MessageRetentionPeriod" ? 900 : 60),
});

const seconds = (max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(max));

const queueSchema = queue.defineSchema({
  QueueUrl: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  QueueArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
    immutable: true,
  },
  QueueName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
    // [a-zA-Z0-9-_], a FIFO queue's name ends in .fifo
    physicalName: {
      maxLength: 80,
      ending: (params) => (params.FifoQueue === true ? ".fifo" : ""),
      base: nameBase,
    },
  },
  FifoQueue: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
  },
  VisibilityTimeout: {
    propertyType: "param",
    presence: "optional",
    value: seconds(43_200),
  },
  MessageRetentionPeriod: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.number(),
      v.integer(),
      v.minValue(60),
      v.maxValue(1_209_600),
    ),
  },
  DelaySeconds: {
    propertyType: "param",
    presence: "optional",
    value: seconds(900),
  },
  ReceiveMessageWaitTimeSeconds: {
    propertyType: "param",
    presence: "optional",
    value: seconds(20),
  },
  MaximumMessageSize: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.number(),
      v.integer(),
      v.minValue(1_024),
      v.maxValue(1_048_576),
    ),
  },
  RedrivePolicy: {
    propertyType: "param",
    presence: "optional",
    value: v.union([
      v.literal(""),
      v.object({
        deadLetterTargetArn: v.string(),
        maxReceiveCount: v.pipe(
          v.number(),
          v.integer(),
          v.minValue(1),
          v.maxValue(1_000),
        ),
      }),
    ]),
  },
  RedriveAllowPolicy: {
    propertyType: "param",
    presence: "optional",
    value: v.union([
      v.literal(""),
      v.variant("redrivePermission", [
        v.object({ redrivePermission: v.picklist(["allowAll", "denyAll"]) }),
        v.object({
          redrivePermission: v.literal("byQueue"),
          sourceQueueArns: v.pipe(
            v.array(v.string()),
            v.minLength(1),
            v.maxLength(10),
          ),
        }),
      ]),
    ]),
  },
  ContentBasedDeduplication: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  DeduplicationScope: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.DeduplicationScope),
  },
  FifoThroughputLimit: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.FifoThroughputLimit),
  },
} as const);

/**
 * An SQS queue, standard or FIFO. Deploy generates its name, which ends in
 * `.fifo` for a FIFO queue. Create refuses a name that a queue already has,
 * so deploy takes the queue over. Delete succeeds when the queue is already
 * gone.
 *
 * Follows the blueprint `aws/sqs/queue` at version 1.8.0.
 */
export const Queue = queueSchema.defineOperations({
  // CreateQueue returns an existing queue of the same name instead of
  // failing, when the request's attributes match the queue's, so create
  // checks for the queue first.
  create: async (params) => {
    checkQueueName(params);
    checkContentBasedDeduplication(params);
    if (await getQueueUrl(params.QueueName)) {
      throw new ResourceAlreadyExistsError(
        `An SQS queue named ${params.QueueName} already exists`,
      );
    }
    const { QueueName, FifoQueue, ...attributes } = params;
    const sqs = sqsClient();
    try {
      const { QueueUrl } = await sqs.createQueue({
        QueueName,
        Attributes: {
          ...toAttributes(attributes),
          ...(FifoQueue ? { FifoQueue: "true" } : {}),
        },
      });
      return { QueueUrl };
    } catch (error) {
      const known = matchError(error, sqs.createQueue);
      if (known?.code === "QueueDeletedRecently") {
        throw new ResourceOperationPendingError(
          "Waiting to reuse the name of a recently deleted queue",
          { retryAfterMs: 5_000, cause: error },
        );
      }
      throw mapToStandardCreateError(error, { known });
    }
  },

  // The queue's key is its URL, which a takeover has to look up by name.
  find: async (params) => {
    const QueueUrl = await getQueueUrl(params.QueueName);
    if (QueueUrl) return { QueueUrl };
    throw new ResourceNotFoundError(
      `No SQS queue is named ${params.QueueName}`,
    );
  },

  read: async (key) => {
    const sqs = sqsClient();
    let Attributes: QueueAttributes;
    try {
      ({ Attributes } = await sqs.getQueueAttributes({
        QueueUrl: key.QueueUrl,
        AttributeNames: ["All"],
      }));
    } catch (error) {
      const known = matchError(error, sqs.getQueueAttributes);
      if (known?.kind === "not found") {
        throw new ResourceNotFoundError("SQS queue was not found", {
          cause: error,
        });
      }
      throw mapToStandardError(error, { known });
    }
    return {
      QueueUrl: key.QueueUrl,
      QueueArn: Attributes.QueueArn,
      QueueName: key.QueueUrl.split("/").pop()!,
      FifoQueue: Attributes.FifoQueue === "true",
      VisibilityTimeout: Number(Attributes.VisibilityTimeout),
      MessageRetentionPeriod: Number(Attributes.MessageRetentionPeriod),
      DelaySeconds: Number(Attributes.DelaySeconds),
      ReceiveMessageWaitTimeSeconds: Number(
        Attributes.ReceiveMessageWaitTimeSeconds,
      ),
      MaximumMessageSize: Number(Attributes.MaximumMessageSize),
      // SQS returns a redrive policy only when the queue has one. A missing
      // policy is read as "", and not undefined, so that deploy detects a
      // policy that was removed outside Notation.
      RedrivePolicy: Attributes.RedrivePolicy
        ? JSON.parse(Attributes.RedrivePolicy)
        : "",
      RedriveAllowPolicy: Attributes.RedriveAllowPolicy
        ? JSON.parse(Attributes.RedriveAllowPolicy)
        : "",
      ContentBasedDeduplication:
        Attributes.ContentBasedDeduplication === undefined
          ? undefined
          : Attributes.ContentBasedDeduplication === "true",
      DeduplicationScope: Attributes.DeduplicationScope,
      FifoThroughputLimit: Attributes.FifoThroughputLimit,
    };
  },

  update: async (key, patch, params) => {
    checkContentBasedDeduplication(params);
    const attributes: Record<string, string> = {};
    for (const name of ATTRIBUTE_NAMES) {
      if (!(name in patch)) continue;
      const value = patch[name];
      // The patch can have params that the queue never had, so a standard
      // queue's patch can have a FIFO attribute that is undefined.
      if (value === undefined && !params.FifoQueue && isFifoAttribute(name)) {
        continue;
      }
      attributes[name] =
        value === undefined ? ATTRIBUTE_DEFAULTS[name] : encode(value);
    }
    // SQS refuses a SetQueueAttributes without attributes.
    if (Object.keys(attributes).length === 0) return;
    try {
      await sqsClient().setQueueAttributes({
        QueueUrl: key.QueueUrl,
        Attributes: attributes as QueueAttributeInput,
      });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: async (key) => {
    const sqs = sqsClient();
    try {
      await sqs.deleteQueue(key);
    } catch (error) {
      const known = matchError(error, sqs.deleteQueue);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },
});

export type QueueInstance = InstanceType<typeof Queue>;

function isFifoAttribute(name: string): name is FifoAttribute {
  return (FIFO_ATTRIBUTES as readonly string[]).includes(name);
}

type QueueAttributes = Awaited<
  ReturnType<ReturnType<typeof sqsClient>["getQueueAttributes"]>
>["Attributes"];

type QueueAttributeInput = SetQueueAttributesInput["Attributes"];

// SQS refuses a FIFO queue whose name doesn't end in .fifo, and a standard
// queue whose name does. The check runs before create looks the name up, so
// that create doesn't report a queue of the other type as this one, which
// deploy would take over. For a standard queue it also gives a clearer
// message than SQS, which answers that the name can only include
// alphanumeric characters, hyphens and underscores.
function checkQueueName(params: QueueParams) {
  const { QueueName, FifoQueue } = params;
  const endsInFifo = QueueName.endsWith(".fifo");
  if (FifoQueue === true && !endsInFifo) {
    throw new Error(
      `The SQS queue name ${JSON.stringify(QueueName)} doesn't end in .fifo, which a FIFO queue's name must. Add .fifo to the name, or leave QueueName out so that deploy generates it.`,
    );
  }
  if (FifoQueue !== true && endsInFifo) {
    throw new Error(
      `The SQS queue name ${JSON.stringify(QueueName)} ends in .fifo, which only a FIFO queue's name can. Set FifoQueue to true, or give the queue a name that doesn't end in .fifo.`,
    );
  }
}

// SQS refuses ContentBasedDeduplication on a standard queue with
// "Unknown Attribute ContentBasedDeduplication.", which doesn't say why.
// SQS's errors for DeduplicationScope and FifoThroughputLimit on a standard
// queue name FifoQueue, so those are left to SQS.
function checkContentBasedDeduplication(params: QueueParams) {
  if (params.ContentBasedDeduplication !== undefined && !params.FifoQueue) {
    throw new Error(
      "ContentBasedDeduplication applies only to a FIFO queue. Set FifoQueue to true, or leave ContentBasedDeduplication out.",
    );
  }
}

/**
 * Returns the URL of the queue named `QueueName`, or undefined when no queue
 * has the name.
 */
async function getQueueUrl(QueueName: string): Promise<string | undefined> {
  const sqs = sqsClient();
  try {
    const { QueueUrl } = await sqs.getQueueUrl({ QueueName });
    // Only a missing-queue error proves the name is free.
    if (!QueueUrl) {
      throw new Error("SQS returned no QueueUrl for " + QueueName);
    }
    return QueueUrl;
  } catch (error) {
    // GetQueueUrl also answers QueueDoesNotExist for a queue that the caller
    // can't access, with another message, which the blueprint calls a
    // permission error.
    const known = matchError(error, sqs.getQueueUrl);
    if (known?.kind === "permission" && known.code === "QueueDoesNotExist") {
      throw new Error(
        `SQS could not find the queue ${QueueName} or you do not have access to it. Check the queue name, AWS region and sqs:GetQueueUrl permission.`,
        { cause: error },
      );
    }
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

// An empty policy is left out, as a new queue has no policy, and SQS might
// not accept "" in CreateQueue.
function toAttributes(attributes: QueueAttributeParams) {
  const encoded: Record<string, string> = {};
  for (const name of ATTRIBUTE_NAMES) {
    const value = attributes[name];
    if (value !== undefined && value !== "") encoded[name] = encode(value);
  }
  return encoded as QueueAttributeInput;
}

// SQS takes every attribute as a string, and a policy as JSON.
const encode = (value: string | number | boolean | object) =>
  typeof value === "object" ? JSON.stringify(value) : String(value);
