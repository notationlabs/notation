import * as v from "valibot";
import {
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
} from "@notation/resource";
import type { TagResourceType } from "@notation/blueprints-aws-route53/tag";
import { tagsValue } from "src/resources/tags";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardError,
} from "src/resources/utils/errors";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { amazonRoute53Client } from "./client";

// AWS documents both 10 and 50 as the limit of a health check, and 10 as the
// limit of a hosted zone.
export const route53Tags = v.pipe(
  tagsValue,
  v.maxEntries(10, "Expected at most 10 tags"),
);

/** Returns the tags of a resource, without the ones that AWS sets. */
export async function readTags(
  ResourceType: TagResourceType,
  ResourceId: string,
): Promise<Tags> {
  try {
    const { ResourceTagSet } = await amazonRoute53Client().listTagsForResource({
      ResourceType,
      ResourceId,
    });
    return tagsOfList(ResourceTagSet.Tags, "Key", "Value");
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/** Makes the tags of a resource equal to `wanted`. */
export async function writeTags(
  ResourceType: TagResourceType,
  ResourceId: string,
  wanted: Tags,
): Promise<void> {
  const current = await readTags(ResourceType, ResourceId);
  const route53 = amazonRoute53Client();
  try {
    await replaceTags(current, wanted, {
      untag: (RemoveTagKeys) =>
        route53.changeTagsForResource({
          ResourceType,
          ResourceId,
          RemoveTagKeys,
        }),
      tag: (tags) =>
        route53.changeTagsForResource({
          ResourceType,
          ResourceId,
          AddTags: tagList(tags, "Key", "Value"),
        }),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/**
 * Sets the tags of a resource that the create has just made, because Route 53
 * takes no tags in a create. The ID is recorded only when the create returns,
 * so an error here could leave a resource that no deploy knows.
 *
 * If the call can succeed later, the error makes deploy call the create again
 * with `Id` in its context. If not, this removes the new resource.
 */
export async function tagCreated(
  ResourceType: TagResourceType,
  ResourceId: string,
  tags: Tags | undefined,
  remove: () => Promise<unknown>,
): Promise<void> {
  const AddTags = tagList(tags, "Key", "Value");
  if (!AddTags) return;
  try {
    await amazonRoute53Client().changeTagsForResource({
      ResourceType,
      ResourceId,
      AddTags,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (
      awsCallMayHaveTakenEffect(error) ||
      ResourceOperationPendingError.is(mapToStandardError(error))
    ) {
      throw new ResourceOperationPendingError(
        `Route 53 created the ${ResourceType} ${ResourceId}, but hasn't set its tags yet: ${reason}`,
        {
          retryAfterMs: 10_000,
          callbackContext: { Id: ResourceId },
          cause: error,
        },
      );
    }
    try {
      await remove();
    } catch {
      throw new ResourceCreationUnknownError(
        `Route 53 created the ${ResourceType} ${ResourceId}, but refused its tags, and deploy couldn't delete it again. Delete it in Route 53 before you deploy again. Route 53 answered: ${reason}`,
        { cause: error },
      );
    }
    throw error;
  }
}
