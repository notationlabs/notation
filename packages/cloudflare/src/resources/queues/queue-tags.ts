import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { PutQueueTagsInput } from "@notation/blueprints-cloudflare/queues";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { queues } from "src/api/queues";
import { inChangeQueue } from "src/resources/change-queue";
import { tagsSchema } from "src/resources/tags";
import { Queue } from "./queue";
import { queueIdSchema } from "./schemas";

type QueueTagsKey = { AccountId: string; QueueId: string };

type QueueTagsParams = { Tags: Record<string, string> };

export type QueueTagsSchema = {
  Key: QueueTagsKey;
  CreateParams: QueueTagsKey & QueueTagsParams;
  UpdateParams: QueueTagsParams;
  ReadResult: {};
};

const queueTags = resource<QueueTagsSchema>({
  type: "cloudflare/queues/QueueTags",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // Cloudflare keeps the tags of a deleted queue.
  blocksDeleteOf: [Queue.type],
});

const queueTagsSchema = queueTags.defineSchema({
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
    primaryKey: true,
    value: queueIdSchema,
  },
  /** All of the queue's tags, 1 to 25 of them. Keys are case-sensitive. */
  Tags: {
    propertyType: "param",
    presence: "required",
    value: tagsSchema("A queue", "QueueTags"),
  },
} as const);

const tagsRequest = (key: QueueTagsKey) => ({
  account_id: key.AccountId,
  resource_id: key.QueueId,
});

const putRequest = (
  key: QueueTagsKey,
  { Tags }: QueueTagsParams,
): PutQueueTagsInput => ({ ...tagsRequest(key), tags: Tags });

// A queue without tags has an empty record.
async function getTags(key: QueueTagsKey) {
  try {
    const { tags, etag } = await queues.getQueueTags(tagsRequest(key));
    return { tags, etag, isTagged: Object.keys(tags).length > 0 };
  } catch (error) {
    throw mapToStandardError(error);
  }
}

const alreadyTagged = (key: QueueTagsKey) =>
  `The queue ${key.QueueId} in the Cloudflare account ${key.AccountId} already has tags. Put all of the queue's tags in one QueueTags. If you changed the id of the queue's QueueTags, deploy without the resource, then add it with the new id and deploy again. If the tags were set outside notation, delete them and deploy again.`;

/**
 * The tags of a Cloudflare queue. An update replaces all of the queue's tags,
 * so this resource manages all of them.
 *
 * Create fails when the queue already has tags, so tags that were set
 * elsewhere aren't replaced, or deleted by a later destroy.
 *
 * Follows the blueprint `cloudflare/queues/queue-tags` at version 1.1.0.
 */
export const QueueTags = queueTagsSchema.defineOperations({
  // Check first, as the PUT replaces tags that exist. With the ETag of the
  // check, Cloudflare refuses the PUT when the tags changed in between. It can
  // still accept two PUTs with the same ETag that arrive at the same moment, so
  // the change queue keeps apart two QueueTags for the queue.
  create: async (params) => {
    const id = JSON.stringify(["queue-tags", params.AccountId, params.QueueId]);
    await inChangeQueue(id, async () => {
      const { etag, isTagged } = await getTags(params);
      if (isTagged) throw new Error(alreadyTagged(params));
      try {
        await queues.putQueueTags({
          ...putRequest(params, params),
          "If-Match": etag,
        });
      } catch (error) {
        const known = matchError(error, queues.putQueueTags);
        // 1019: the tags changed after the check.
        if (known?.code === "1019") {
          throw new Error(alreadyTagged(params), { cause: error });
        }
        throw mapToStandardCreateError(error, { known });
      }
    });
  },

  read: async (key) => {
    const { tags, isTagged } = await getTags(key);
    if (!isTagged) throw new ResourceNotFoundError("The queue has no tags");
    return { ...key, Tags: tags };
  },

  update: async (key, _patch, params) => {
    try {
      await queues.putQueueTags(putRequest(key, params));
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  // Also succeeds when the queue has no tags.
  delete: async (key) => {
    try {
      await queues.deleteQueueTags(tagsRequest(key));
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  deriveParams: () => ({ AccountId: accountId() }),
});

export type QueueTagsInstance = InstanceType<typeof QueueTags>;
