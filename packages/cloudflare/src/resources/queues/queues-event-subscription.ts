import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateEventSubscriptionInput,
  ListEventSubscriptionsOutput,
} from "@notation/blueprints-cloudflare/queues";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { queues } from "src/api/queues";
import { inChangeQueue } from "src/resources/change-queue";
import { findCreated } from "src/resources/find-created";
import { WorkerScript } from "src/resources/workers/worker-script";
import { Workflow } from "src/resources/workflows/workflow";
import { missingQueueError } from "./missing-queue";
import { queueIdSchema } from "./schemas";

type SourceRequest = NonNullable<CreateEventSubscriptionInput["source"]>;
type StoredSubscription = ListEventSubscriptionsOutput["result"][number];

const selector = v.pipe(v.string(), v.minLength(1));

const sourceSchema = v.variant("Type", [
  v.strictObject({
    Type: v.literal("workflows.workflow"),
    /** The workflow, which must exist. */
    WorkflowName: selector,
  }),
  v.strictObject({
    Type: v.literal("workersBuilds.worker"),
    /** The Worker whose builds send events. Cloudflare doesn't check it. */
    WorkerName: selector,
  }),
  v.strictObject({
    Type: v.literal("workers.script"),
    /** The tag of the Worker's script, which isn't its name. */
    ScriptTag: selector,
  }),
  v.strictObject({
    Type: v.literal("workersAi.model"),
    ModelName: selector,
  }),
  // These have no selector.
  v.strictObject({
    Type: v.picklist([
      "browserRun",
      "images",
      "kv",
      "r2",
      "superSlurper",
      "vectorize",
    ]),
  }),
]);

type Source = v.InferOutput<typeof sourceSchema>;

type QueuesEventSubscriptionKey = { AccountId: string; SubscriptionId: string };

type QueuesEventSubscriptionUpdateParams = {
  SubscriptionName: string;
  QueueId: string;
  Events: string[];
  Enabled?: boolean;
};

type QueuesEventSubscriptionCreateParams =
  QueuesEventSubscriptionUpdateParams & { AccountId: string; Source: Source };

export type QueuesEventSubscriptionSchema = {
  Key: QueuesEventSubscriptionKey;
  CreateParams: QueuesEventSubscriptionCreateParams;
  UpdateParams: QueuesEventSubscriptionUpdateParams;
  ReadResult: {};
};

const queuesEventSubscription = resource<QueuesEventSubscriptionSchema>({
  type: "cloudflare/queues/QueuesEventSubscription",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // Cloudflare keeps the subscription of a deleted workflow or Worker. It isn't
  // known whether it also gets the events of one that is created again with the
  // name, so a replace of the source creates the subscription again.
  blocksDeleteOf: [Workflow.type, WorkerScript.type],
});

const queuesEventSubscriptionSchema = queuesEventSubscription.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  SubscriptionId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The subscription's name, of up to 256 characters. It doesn't have to be
   * unique.
   */
  SubscriptionName: {
    propertyType: "param",
    presence: "required",
    // Cloudflare refuses a longer name only when it creates the subscription. A
    // PATCH accepts it, and a later replace would then fail.
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
  },
  /**
   * The ID of the queue that gets the events, such as the `QueueId` output of a
   * `Queue`.
   */
  QueueId: {
    propertyType: "param",
    presence: "required",
    value: queueIdSchema,
  },
  /** What sends the events, such as one workflow. */
  Source: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: sourceSchema,
  },
  /**
   * The events to send, by their short names, such as `instance.started`. Which
   * ones exist depends on the type of the source.
   */
  Events: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.array(v.pipe(v.string(), v.minLength(1))),
      v.minLength(1, "Events needs at least one event."),
    ),
  },
  /** Whether Cloudflare sends new events to the queue. */
  Enabled: {
    propertyType: "param",
    presence: "optional",
    default: true,
    value: v.boolean(),
  },
} as const);

const keyRequest = (key: QueuesEventSubscriptionKey) => ({
  account_id: key.AccountId,
  subscription_id: key.SubscriptionId,
});

const configRequest = (params: QueuesEventSubscriptionUpdateParams) => ({
  name: params.SubscriptionName,
  // The PATCH keeps the value of a field that the request leaves out, so a
  // subscription would stay disabled after `Enabled` is removed from the config.
  enabled: params.Enabled ?? true,
  events: params.Events,
  destination: { type: "queues.queue" as const, queue_id: params.QueueId },
});

function sourceRequest(source: Source): SourceRequest {
  switch (source.Type) {
    case "workflows.workflow":
      return { type: source.Type, workflow_name: source.WorkflowName };
    case "workersBuilds.worker":
      return { type: source.Type, worker_name: source.WorkerName };
    case "workers.script":
      return { type: source.Type, script_tag: source.ScriptTag };
    case "workersAi.model":
      return { type: source.Type, model_name: source.ModelName };
    default:
      return { type: source.Type };
  }
}

/** Returns the queue's subscriptions with the name and the source, the newest first. */
async function listMatching(params: QueuesEventSubscriptionCreateParams) {
  const source = Object.entries(sourceRequest(params.Source));
  const matches = (stored: StoredSubscription) =>
    stored.name === params.SubscriptionName &&
    source.every(
      ([field, value]) =>
        stored.source?.[field as keyof SourceRequest] === value,
    );
  try {
    const { result } = await queues.listEventSubscriptions({
      account_id: params.AccountId,
      queue_id: params.QueueId,
      order: "created_at",
      direction: "desc",
      per_page: 100,
    });
    return result.filter(matches);
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/** Describes a source, such as `workflows.workflow orders`. */
const describeSource = (source: Source) =>
  Object.values(sourceRequest(source)).join(" ");

const existsMessage = (params: QueuesEventSubscriptionCreateParams) =>
  `The Cloudflare account ${params.AccountId} already has an event subscription for the source ${describeSource(params.Source)}, and Cloudflare allows only one. Put all of the source's events in one QueuesEventSubscription. If you changed the id of the QueuesEventSubscription, deploy without the resource, then add it with the new id and deploy again. If the subscription was added outside notation, or by a deploy that failed partway, delete it and deploy again.`;

/**
 * Returns an error that says what to check when Cloudflare refused the events,
 * or `undefined` for any other error. Cloudflare's own message for an update
 * is only `Missing required params`.
 */
function refusedEvents(
  params: QueuesEventSubscriptionUpdateParams,
  error: unknown,
  known: { kind: string } | undefined,
): Error | undefined {
  if (known?.kind !== "invalid input") return undefined;
  return new Error(
    `Cloudflare refused the event subscription ${params.SubscriptionName}: ${(error as Error).message}. Check that the source has each of the Events (${params.Events.join(", ")}). Use the short name of an event, such as instance.started, not cf.workflows.workflow.instance.started.`,
    { cause: error },
  );
}

/**
 * A subscription that sends events of a Cloudflare service, such as the start
 * of a workflow's instance, to a queue. Create fails when the source already
 * has a subscription. Deploy doesn't take over an existing one, because a later
 * destroy would then delete it.
 *
 * Cloudflare can't change the source, so deploy replaces the subscription.
 * Events that are already in the queue stay there.
 *
 * Follows the blueprint `cloudflare/queues/event-subscription` at version
 * 1.0.0.
 */
export const QueuesEventSubscription =
  queuesEventSubscriptionSchema.defineOperations({
    // There is no `find`, because deploy takes over whatever `find` returns, even
    // a subscription that it didn't create. Instead, `create` looks for the
    // subscription itself when the outcome of its call is unknown. It recovers
    // only one that wasn't listed before the call.
    //
    // Cloudflare can answer the second of two creates at the same moment with
    // a server error instead of the 405. `create` could then take the first
    // one's subscription for its own, so creates for a source wait for each
    // other.
    create: async (params) => {
      const source = Object.values(sourceRequest(params.Source));
      const queue = ["event-subscription", params.AccountId, ...source];
      return inChangeQueue(JSON.stringify(queue), async () => {
        const before = await listMatching(params);
        try {
          const created = await queues.createEventSubscription({
            account_id: params.AccountId,
            source: sourceRequest(params.Source),
            ...configRequest(params),
          });
          return { SubscriptionId: created.id };
        } catch (error) {
          const known = matchError(error, queues.createEventSubscription);
          // A plain error, so that deploy doesn't take the subscription over.
          if (known?.kind === "refused") {
            throw new Error(existsMessage(params), { cause: error });
          }
          const mapped =
            missingQueueError(error) ??
            refusedEvents(params, error, known) ??
            mapToStandardCreateError(error, { known });
          if (!ResourceCreationUnknownError.is(mapped)) throw mapped;
          const created = await findCreated(async () =>
            (await listMatching(params)).find(
              ({ id }) => !before.some((old) => old.id === id),
            ),
          );
          if (!created) throw mapped;
          return { SubscriptionId: created.id };
        }
      });
    },

    read: async (key) => {
      try {
        const stored = await queues.getEventSubscription(keyRequest(key));
        // The read leaves out the source, because Cloudflare returns it with a
        // `name` that the config doesn't have. Its PATCH has no field for the
        // source.
        return {
          AccountId: key.AccountId,
          SubscriptionId: key.SubscriptionId,
          SubscriptionName: stored.name,
          QueueId: stored.destination?.queue_id,
          Events: stored.events,
          Enabled: stored.enabled,
        };
      } catch (error) {
        const known = matchError(error, queues.getEventSubscription);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      throw new ResourceNotFoundError("Event subscription was not found");
    },

    update: async (key, _patch, params) => {
      try {
        await queues.updateEventSubscription({
          ...keyRequest(key),
          ...configRequest(params),
        });
      } catch (error) {
        const known = matchError(error, queues.updateEventSubscription);
        throw (
          missingQueueError(error) ??
          refusedEvents(params, error, known) ??
          mapToStandardError(error, { known })
        );
      }
    },

    delete: async (key) => {
      try {
        await queues.deleteEventSubscription(keyRequest(key));
      } catch (error) {
        const known = matchError(error, queues.deleteEventSubscription);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    deriveParams: () => ({ AccountId: accountId() }),
  });

export type QueuesEventSubscriptionInstance = InstanceType<
  typeof QueuesEventSubscription
>;
