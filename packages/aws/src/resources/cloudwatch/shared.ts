import { change } from "src/resources/utils/calls";
import {
  replaceTags,
  tagList,
  tagsOfList,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { cloudWatchClient } from "./client";

export const takeoverRefusal = (what: string, name: string) =>
  new Error(
    `CloudWatch already has ${what} named ${name}, and Notation can't confirm that this deployment created it. An interrupted deploy can have made it. If it is yours and you don't need it, delete it and deploy again. Otherwise, choose another name.`,
  );

export async function readTags(arn: string | undefined): Promise<Tags> {
  const ResourceARN = tagTarget(arn, "ARN");
  const { Tags } = await change(() =>
    cloudWatchClient().listTagsForResource({ ResourceARN }),
  );
  return tagsOfList(Tags, "Key", "Value");
}

export async function setTags(
  arn: string | undefined,
  wanted: Tags,
): Promise<void> {
  const ResourceARN = tagTarget(arn, "ARN");
  const client = cloudWatchClient();
  const current = await readTags(arn);
  await change(() =>
    replaceTags(current, wanted, {
      untag: (TagKeys) => client.untagResource({ ResourceARN, TagKeys }),
      tag: (tags) =>
        client.tagResource({
          ResourceARN,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}
