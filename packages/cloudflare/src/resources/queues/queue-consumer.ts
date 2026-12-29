import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { CloudflareError } from "@notation/blueprints-cloudflare";
import {
  values,
  type QueueConsumerType,
} from "@notation/blueprints-cloudflare/queues/queue-consumer";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { queues } from "src/api/queues";
import { findCreated } from "src/resources/find-created";
import { WorkerScript } from "src/resources/workers/worker-script";
import { Queue } from "./queue";
import { queueIdSchema, queueNameSchema, wholeNumber } from "./schemas";

type QueueConsumerKey = {
  AccountId: string;
  QueueId: string;
  ConsumerId: string;
};

type QueueConsumerUpdateParams = {
  DeadLetterQueue?: string | null;
  BatchSize?: number;
  MaxRetries?: number;
  RetryDelay?: number;
  MaxConcurrency?: number | null;
  MaxWaitTimeMs?: number;
  VisibilityTimeoutMs?: number;
};

type QueueConsumerCreateParams = QueueConsumerUpdateParams & {
  AccountId: string;
  QueueId: string;
  Type: QueueConsumerType;
  ScriptName?: string;
};

export type QueueConsumerSchema = {
  Key: QueueConsumerKey;
  CreateParams: QueueConsumerCreateParams;
  UpdateParams: QueueConsumerUpdateParams;
  ReadResult: {};
};

const queueConsumer = resource<QueueConsumerSchema>({
  type: "cloudflare/queues/QueueConsumer",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // Cloudflare deletes a queue's consumer with the queue. It refuses to delete
  // the dead-letter queue of a consumer, and a Worker that has a consumer.
  blocksDeleteOf: [Queue.type, WorkerScript.type],
  // For a while after a write, Cloudflare's reads can miss a new consumer, or
  // return the old settings of a changed one. It is usually under a second. The
  // longest that tests have seen is 23 seconds.
  readLagsCreate: true,
  readLag: 30,
});

const queueConsumerSchema = queueConsumer.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  /** The ID of the queue, such as the `QueueId` output of a `Queue`. */
  QueueId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: queueIdSchema,
  },
  ConsumerId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * `worker` sends the messages to the `queue` handler of a Worker.
   * `http_pull` lets HTTP clients pull them.
   */
  Type: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.type),
  },
  /**
   * The name of the Worker that gets the messages, which must have a `queue`
   * handler. Required for the type `worker`, and refused for `http_pull`.
   */
  // Immutable, because Cloudflare answers a PUT with another name as if it had
  // changed the Worker, and keeps the old one.
  ScriptName: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /**
   * The name of the queue that gets a message after its last retry. Without
   * it, Cloudflare deletes the message. Cloudflare creates a queue that
   * doesn't exist, and deploy has no record of that queue, so take the name
   * from the `QueueName` output of a `Queue`.
   */
  DeadLetterQueue: {
    propertyType: "param",
    presence: "optional",
    default: null,
    value: v.nullable(queueNameSchema),
  },
  /** The most messages in a batch, from 1 to 100. */
  BatchSize: {
    propertyType: "param",
    presence: "optional",
    default: 10,
    value: wholeNumber(1, 100),
  },
  /** How often Cloudflare retries a message, from 0 to 100 times. */
  MaxRetries: {
    propertyType: "param",
    presence: "optional",
    default: 3,
    value: wholeNumber(0, 100),
  },
  /** The seconds before a message is retried, from 0 to 86,400. */
  RetryDelay: {
    propertyType: "param",
    presence: "optional",
    default: 0,
    value: wholeNumber(0, 86_400),
  },
  /**
   * The most invocations of the Worker at the same time, from 1 to 250.
   * Without it, Cloudflare scales them. Only for the type `worker`.
   */
  MaxConcurrency: {
    propertyType: "param",
    presence: "optional",
    default: null,
    value: v.nullable(wholeNumber(1, 250)),
  },
  /**
   * The milliseconds that Cloudflare waits for a batch to fill, from 0 to
   * 60,000. Only for the type `worker`.
   */
  MaxWaitTimeMs: {
    propertyType: "param",
    presence: "optional",
    default: 5_000,
    value: wholeNumber(0, 60_000),
  },
  /**
   * The milliseconds for which other clients don't get a message that a client
   * pulled, from 0 to 43,200,000. Only for the type `http_pull`.
   */
  VisibilityTimeoutMs: {
    propertyType: "param",
    presence: "optional",
    default: 30_000,
    value: wholeNumber(0, 43_200_000),
  },
} as const);

const queueRequest = (key: { AccountId: string; QueueId: string }) => ({
  account_id: key.AccountId,
  queue_id: key.QueueId,
});

const keyRequest = (key: QueueConsumerKey) => ({
  ...queueRequest(key),
  consumer_id: key.ConsumerId,
});

const configRequest = (params: QueueConsumerCreateParams) => ({
  type: params.Type,
  script_name: params.ScriptName,
  dead_letter_queue: params.DeadLetterQueue ?? undefined,
  settings: {
    batch_size: params.BatchSize,
    max_retries: params.MaxRetries,
    retry_delay: params.RetryDelay,
    max_concurrency: params.MaxConcurrency ?? undefined,
    max_wait_time_ms: params.MaxWaitTimeMs,
    visibility_timeout_ms: params.VisibilityTimeoutMs,
  },
});

async function listConsumers(params: QueueConsumerCreateParams) {
  try {
    return await queues.listQueueConsumers(queueRequest(params));
  } catch (error) {
    throw missingQueueError(error) ?? mapToStandardError(error);
  }
}

const MISSING_QUEUE_RETRY_MS = 2_000;

/**
 * Returns a pending error when Cloudflare answered that the queue doesn't
 * exist, so that deploy tries the create again. Cloudflare can answer this for
 * several seconds after it creates a queue.
 */
function missingQueueError(error: unknown) {
  // The blueprint doesn't list this error for the POST, so `matchError` doesn't
  // know it there.
  if (!(error instanceof CloudflareError && error.code === "11000")) return;
  return new ResourceOperationPendingError(error.message, {
    retryAfterMs: MISSING_QUEUE_RETRY_MS,
    advice: "Check that QueueId is the ID of a queue in this account.",
    cause: error,
  });
}

const hasConsumerMessage = (params: QueueConsumerCreateParams) =>
  `The queue ${params.QueueId} in the Cloudflare account ${params.AccountId} already has a consumer, and a queue can have only one. If you changed the id of the QueueConsumer, deploy without the resource, then add it with the new id and deploy again. If the consumer was added outside notation, or by a deploy that failed partway, delete it and deploy again.`;

/** The params that only one type of consumer has. */
const paramsOfType = {
  worker: ["ScriptName", "MaxConcurrency", "MaxWaitTimeMs"],
  http_pull: ["VisibilityTimeoutMs"],
} as const satisfies Record<
  QueueConsumerType,
  readonly (keyof QueueConsumerCreateParams)[]
>;

/**
 * Returns whether the config sets `param`. It doesn't read a value that plan
 * doesn't know yet, because plan would then treat every derived param as
 * unknown.
 */
function isSet(config: object, param: string): boolean {
  const property = Object.getOwnPropertyDescriptor(config, param);
  return (
    property !== undefined && (property.get ? true : property.value != null)
  );
}

/** Throws when the config has a param of the other type, or lacks one. */
function checkParamsOfType(config: { Type?: QueueConsumerType }) {
  const { Type } = config;
  if (!Type) return; // The schema reports it.
  const other = Type === "worker" ? "http_pull" : "worker";
  for (const param of paramsOfType[other]) {
    if (isSet(config, param)) {
      throw new Error(
        `A queue consumer of the type ${Type} can't have ${param}. Only the type ${other} has it.`,
      );
    }
  }
  if (Type === "worker" && !isSet(config, "ScriptName")) {
    throw new Error(
      "A queue consumer of the type worker needs ScriptName, the name of the Worker that gets the messages.",
    );
  }
}

/**
 * The consumer of a Cloudflare queue: a Worker that Cloudflare sends the
 * messages to, or access for HTTP clients that pull them. Create fails when
 * the queue has a consumer already. Deploy doesn't take over an existing
 * consumer, because a later destroy would then delete it.
 *
 * Cloudflare can't change the type or the Worker of a consumer, so deploy
 * replaces the consumer. The queue isn't deleted, but has no consumer for a
 * moment.
 *
 * Follows the blueprint `cloudflare/queues/queue-consumer` at version 1.3.0.
 */
export const QueueConsumer = queueConsumerSchema.defineOperations({
  // There is no `find`, because deploy takes over whatever `find` returns, even
  // a consumer that it didn't create. Instead, `create` looks for the consumer
  // itself when the outcome of its call is unknown. It recovers only a consumer
  // that wasn't listed before the call, and that has the requested type and
  // Worker, as another writer can fill the slot while the POST is in flight.
  create: async (params) => {
    // A consumer in this list doesn't fail the create, because Cloudflare can
    // still list the one that a replace has just deleted. The POST refuses a
    // queue that has a consumer.
    const before = await listConsumers(params);
    try {
      const created = await queues.createQueueConsumer({
        ...queueRequest(params),
        ...configRequest(params),
      });
      return { ConsumerId: created.consumer_id };
    } catch (error) {
      const known = matchError(error, queues.createQueueConsumer);
      // A plain error, so that deploy doesn't take the consumer over.
      if (known?.kind === "already exists") {
        throw new Error(hasConsumerMessage(params), { cause: error });
      }
      const mapped =
        missingQueueError(error) ?? mapToStandardCreateError(error, { known });
      if (!ResourceCreationUnknownError.is(mapped)) throw mapped;
      const created = await findCreated(async () => {
        // A queue has at most one consumer.
        const [candidate, ...others] = await listConsumers(params);
        if (others.length > 0 || candidate?.type !== params.Type) return;
        if (before.some((old) => old.consumer_id === candidate.consumer_id)) {
          return;
        }
        if (
          params.Type === "worker" &&
          candidate.script !== params.ScriptName
        ) {
          return;
        }
        return candidate;
      });
      if (!created) throw mapped;
      return { ConsumerId: created.consumer_id };
    }
  },

  read: async (key) => {
    try {
      const consumer = await queues.getQueueConsumer(keyRequest(key));
      const { settings = {} } = consumer;
      const common = {
        ...key,
        Type: consumer.type,
        // Cloudflare leaves out the queue and the limit when they aren't set.
        DeadLetterQueue: consumer.dead_letter_queue || null,
        BatchSize: settings.batch_size,
        MaxRetries: settings.max_retries,
        RetryDelay: settings.retry_delay,
      };
      // Cloudflare also returns a wait time for an HTTP pull consumer, which
      // can't be set.
      return consumer.type === "worker"
        ? {
            ...common,
            ScriptName: consumer.script,
            MaxConcurrency: settings.max_concurrency ?? null,
            MaxWaitTimeMs: settings.max_wait_time_ms,
          }
        : { ...common, VisibilityTimeoutMs: settings.visibility_timeout_ms };
    } catch (error) {
      // The consumer doesn't exist, or its queue doesn't.
      const known = matchError(error, queues.getQueueConsumer);
      if (known?.kind !== "not found") {
        throw mapToStandardError(error, { known });
      }
    }
    throw new ResourceNotFoundError("Queue consumer was not found");
  },

  // The PUT sets each setting that the request leaves out to Cloudflare's
  // default, and removes the dead-letter queue when the request has none.
  update: async (key, _patch, params) => {
    try {
      await queues.updateQueueConsumer({
        ...keyRequest(key),
        ...configRequest(params),
      });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: async (key) => {
    try {
      await queues.deleteQueueConsumer(keyRequest(key));
    } catch (error) {
      // The consumer is already gone, or its queue is.
      const known = matchError(error, queues.deleteQueueConsumer);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },

  deriveParams: ({ config }) => {
    checkParamsOfType(config);
    return { AccountId: accountId() };
  },
});

export type QueueConsumerInstance = InstanceType<typeof QueueConsumer>;
