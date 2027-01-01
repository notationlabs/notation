import type { TagsResourceType } from "@notation/blueprints-aws-ssm/tags";
import { mapToStandardError } from "src/resources/utils/errors";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { systemsManagerClient } from "./client";
import { knownError } from "./errors";

/** Returns the tags of a resource, without the ones that AWS sets. */
export async function readTags(
  ResourceType: TagsResourceType,
  ResourceId: string,
): Promise<Tags> {
  try {
    const { TagList } = await systemsManagerClient().listTagsForResource({
      ResourceType,
      ResourceId,
    });
    return tagsOfList(TagList, "Key", "Value");
  } catch (error) {
    throw mapToStandardError(error, { known: knownError(error) });
  }
}

/** Makes the tags of a resource equal to `wanted`. */
export async function writeTags(
  ResourceType: TagsResourceType,
  ResourceId: string,
  wanted: Tags,
): Promise<void> {
  const current = await readTags(ResourceType, ResourceId);
  const systemsManager = systemsManagerClient();
  try {
    await replaceTags(current, wanted, {
      untag: (TagKeys) =>
        systemsManager.removeTagsFromResource({
          ResourceType,
          ResourceId,
          TagKeys,
        }),
      tag: (tags) =>
        systemsManager.addTagsToResource({
          ResourceType,
          ResourceId,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    });
  } catch (error) {
    throw mapToStandardError(error, { known: knownError(error) });
  }
}
