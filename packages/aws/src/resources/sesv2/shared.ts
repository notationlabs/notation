import { change, readOrMissing } from "src/resources/utils/calls";
import { resourceArn } from "src/resources/utils/resource-arn";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { seSv2Client } from "./client";

/**
 * Makes the tags of a resource equal to `wanted`. `template` is the form of its
 * ARN, and `parts` has the values in it.
 */
export async function setTags(
  name: string,
  template: string,
  parts: Record<string, string>,
  wanted: Tags = {},
): Promise<void> {
  const ses = seSv2Client();
  const ResourceArn = await resourceArn(template, parts);
  const { Tags } = await readOrMissing(name, () =>
    ses.listTagsForResource({ ResourceArn }),
  );
  await change(() =>
    replaceTags(tagsOfList(Tags, "Key", "Value"), wanted, {
      untag: (TagKeys) => ses.untagResource({ ResourceArn, TagKeys }),
      tag: (tags) =>
        ses.tagResource({
          ResourceArn,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}
