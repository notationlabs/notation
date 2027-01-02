import { mapToStandardError } from "src/resources/utils/errors";
import { replaceTags, tagsOfList, type Tags } from "src/resources/utils/tags";
import { kinesisClient } from "./client";

/** Returns the tags of a stream or a consumer, without the ones that AWS sets. */
export async function readTags(ResourceARN: string): Promise<Tags> {
  const kinesis = kinesisClient();
  try {
    const { Tags } = await kinesis.listTagsForResource({ ResourceARN });
    return tagsOfList(Tags, "Key", "Value");
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/** Makes the tags of a stream or a consumer equal to `wanted`. */
export async function writeTags(
  ResourceARN: string,
  wanted: Tags,
): Promise<void> {
  const current = await readTags(ResourceARN);
  const kinesis = kinesisClient();
  try {
    await replaceTags(current, wanted, {
      untag: (TagKeys) => kinesis.untagResource({ ResourceARN, TagKeys }),
      tag: (Tags) => kinesis.tagResource({ ResourceARN, Tags }),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}
