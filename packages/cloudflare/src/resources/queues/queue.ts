import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  values,
  type QueueJurisdiction,
} from "@notation/blueprints-cloudflare/queues/queue";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { queues } from "src/api/queues";
import { findCreated } from "src/resources/find-created";
import { refuseReplace } from "src/resources/refuse-replace";
import { queueNameSchema, wholeNumber } from "./schemas";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";

type QueueKey = { AccountId: string; QueueId: string };

type QueueUpdateParams = {
  QueueName: string;
  DeliveryDelay?: number;
  DeliveryPaused?: boolean;
  MessageRetentionPeriod?: number;
};

type QueueCreateParams = QueueUpdateParams & {
  AccountId: string;
  Jurisdiction?: QueueJurisdiction;
};

export type QueueSchema = {
  Key: QueueKey;
  CreateParams: QueueCreateParams;
  UpdateParams: QueueUpdateParams;
  ReadResult: {};
};

const queue = resource<QueueSchema>({
  type: "cloudflare/queues/Queue",
  provider: "@notation/cloudflare/resources",
  deletes: "messages",
  // In a run of the e2e test, Cloudflare answered the read straight after a
  // create that the queue doesn't exist. It happens rarely.
  readLagsCreate: true,
});

const queueSchema = queue.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: (previous, desired) =>
      `CLOUDFLARE_ACCOUNT_ID is ${desired}, but this queue was created in the account ${previous}. A queue can't move to another account, and replacing it would delete its messages. Set CLOUDFLARE_ACCOUNT_ID back to ${previous}. To deploy to the other account, first run \`notation destroy\` with the old account, or deploy to another stage.`,
    value: v.string(),
  },
  QueueId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The queue's name: 1 to 63 lowercase letters, digits and hyphens. It can't
   * start or end with a hyphen, and must be unique in the account, in any
   * jurisdiction.
   */
  QueueName: {
    propertyType: "param",
    presence: "required",
    value: queueNameSchema,
  },
  /** Keeps the queue's messages in the jurisdiction. */
  Jurisdiction: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    rejectReplace: (previous, desired) =>
      `The jurisdiction of this queue is ${previous ?? "not set"}, and the code sets it to ${desired ?? "nothing"}. Cloudflare sets the jurisdiction only when it creates a queue, so the change would replace the queue and delete its messages. To make this change, remove the queue from your code and deploy, then add it back and deploy again.`,
    value: v.picklist(values.jurisdiction),
  },
  /**
   * The seconds before a consumer can get a new message, from 0 to 86,400. The
   * producer can set another delay for a message.
   */
  DeliveryDelay: {
    propertyType: "param",
    presence: "optional",
    default: 0,
    value: wholeNumber(0, 86_400),
  },
  /**
   * Whether consumers get no messages. The queue still accepts messages, and
   * they still expire.
   */
  DeliveryPaused: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  /**
   * The seconds after which Cloudflare deletes a message that no consumer
   * processed, from 60 to 1,209,600. The default depends on the account's
   * plan, so it isn't declared here, and deploy notices a value that changed
   * outside notation only when the config sets one.
   */
  MessageRetentionPeriod: {
    propertyType: "param",
    presence: "optional",
    value: wholeNumber(60, 1_209_600),
  },
} as const);

const keyRequest = (key: QueueKey) => ({
  account_id: key.AccountId,
  queue_id: key.QueueId,
});

const configRequest = (params: QueueUpdateParams) => ({
  queue_name: params.QueueName,
  settings: {
    delivery_delay: params.DeliveryDelay,
    delivery_paused: params.DeliveryPaused,
    message_retention_period: params.MessageRetentionPeriod,
  },
});

/** Returns `undefined` if the account has no queue with the name. */
async function findByName(account: string, name: string) {
  try {
    const { result } = await queues.listQueues({
      account_id: account,
      name: [name],
    });
    return result.find((queue) => queue.queue_name === name);
  } catch (error) {
    throw mapToStandardError(error);
  }
}

const nameTakenMessage = (account: string, name: string) =>
  `The Cloudflare account ${account} already has a queue named ${name}. Give this queue another name, or delete the other queue if you no longer need it. If a previous deploy failed partway, the queue may be the one it made, so check it before you delete it.`;

/**
 * A Cloudflare queue. Create fails when the account has a queue with the name,
 * in any jurisdiction. Deploy doesn't take over an existing queue, because a
 * later destroy would then delete it and its messages. Delete deletes the
 * queue with its messages and its consumer. Cloudflare refuses to
 * delete a queue that a Worker is bound to, that is the dead-letter queue of
 * another queue, or that an R2 bucket has event notification rules for.
 *
 * Follows the blueprint `cloudflare/queues/queue` at version 1.3.0.
 */
export const Queue = queueSchema.defineOperations({
  // There is no `find`, because deploy takes over whatever `find` returns, even
  // a queue that it didn't create. Instead, `create` looks for the name itself
  // when the outcome of its call is unknown. No queue had the name just before
  // the call, so it treats one that it finds afterwards as its own. This is
  // wrong only if something else created the name in between.
  create: async (params) => {
    if (await findByName(params.AccountId, params.QueueName)) {
      throw new Error(nameTakenMessage(params.AccountId, params.QueueName));
    }
    try {
      const created = await queues.createQueue({
        account_id: params.AccountId,
        jurisdiction: params.Jurisdiction,
        ...configRequest(params),
      });
      return { QueueId: created.queue_id };
    } catch (error) {
      const known = matchError(error, queues.createQueue);
      // A plain error, so that deploy doesn't take the queue over. The queue
      // may belong to something that notation doesn't manage.
      if (known?.code === "11009") {
        throw new Error(nameTakenMessage(params.AccountId, params.QueueName), {
          cause: error,
        });
      }
      const mapped = mapToStandardCreateError(error, { known });
      if (!ResourceCreationUnknownError.is(mapped)) throw mapped;
      const created = await findCreated(() =>
        findByName(params.AccountId, params.QueueName),
      );
      if (!created) throw mapped;
      return { QueueId: created.queue_id };
    }
  },

  read: async (key) => {
    try {
      const { queue_name, settings } = await queues.getQueue(keyRequest(key));
      // The read leaves out the jurisdiction. It is immutable, and drift in an
      // immutable field plans a replace without calling `rejectReplace`. If
      // Cloudflare reported the jurisdiction differently from how it was sent,
      // the replace would delete the queue and its messages.
      return {
        AccountId: key.AccountId,
        QueueId: key.QueueId,
        QueueName: queue_name,
        DeliveryDelay: settings.delivery_delay,
        // Cloudflare leaves the setting out until it is set.
        DeliveryPaused: settings.delivery_paused ?? false,
        MessageRetentionPeriod: settings.message_retention_period,
      };
    } catch (error) {
      const known = matchError(error, queues.getQueue);
      if (known?.kind !== "not found") {
        throw mapToStandardError(error, { known });
      }
    }
    throw new ResourceNotFoundError("Queue was not found");
  },

  // The PUT sets each setting that the request leaves out to Cloudflare's
  // default. The PATCH would keep its value, so a setting that is removed from
  // the config would stay in effect.
  // The PUT resets the retention period if the request leaves it out.
  update: async (key, patch, params) => {
    let unset: Partial<QueueUpdateParams> = {};
    try {
      const { settings } = await queues.getQueue(keyRequest(key));
      unset = unsetSettings<QueueUpdateParams>(
        patch,
        params,
        { MessageRetentionPeriod: settings.message_retention_period },
        ["MessageRetentionPeriod"],
      );
      await queues.replaceQueue({
        ...keyRequest(key),
        ...configRequest({ ...params, ...unset }),
      });
    } catch (error) {
      const known = matchError(error, queues.replaceQueue);
      if (known?.code === "11009") {
        throw new Error(nameTakenMessage(key.AccountId, params.QueueName), {
          cause: error,
        });
      }
      throw explainUnsetSettings(mapToStandardError(error, { known }), unset);
    }
  },

  delete: async (key) => {
    try {
      await queues.deleteQueue(keyRequest(key));
    } catch (error) {
      const known = matchError(error, queues.deleteQueue);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },

  rejectChange: refuseReplace(
    "Replacing this queue would delete it and its messages.",
  ),

  deriveParams: () => ({ AccountId: accountId() }),
});

export type QueueInstance = InstanceType<typeof Queue>;
