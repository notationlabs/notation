import { mapToStandardError } from "src/resources/utils/errors";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { rdsClient } from "./client";

export async function readTags(ResourceName: string): Promise<Tags> {
  try {
    const { TagList } = await rdsClient().listTagsForResource({ ResourceName });
    return tagsOfList(TagList, "Key", "Value");
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/** Makes the tags of the resource with this ARN equal to `wanted`. */
export async function writeTags(
  ResourceName: string,
  wanted: Tags,
): Promise<void> {
  const rds = rdsClient();
  const current = await readTags(ResourceName);
  try {
    await replaceTags(current, wanted, {
      untag: (TagKeys) => rds.removeTagsFromResource({ ResourceName, TagKeys }),
      tag: (tags) =>
        rds.addTagsToResource({
          ResourceName,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}
