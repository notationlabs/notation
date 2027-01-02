import { mapToStandardError } from "src/resources/utils/errors";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";

/** The calls that RDS, Neptune and DocumentDB have for the tags of an ARN. */
type TagClient = {
  listTagsForResource: (input: {
    ResourceName: string;
  }) => Promise<{ TagList?: { Key?: string; Value?: string }[] }>;
  addTagsToResource: (input: {
    ResourceName: string;
    Tags: { Key: string; Value: string }[];
  }) => Promise<unknown>;
  removeTagsFromResource: (input: {
    ResourceName: string;
    TagKeys: string[];
  }) => Promise<unknown>;
};

export type TagCalls = {
  read: (ResourceName: string) => Promise<Tags>;
  /** Makes the tags of the resource with this ARN equal to `wanted`. */
  write: (ResourceName: string, wanted: Tags) => Promise<void>;
};

export function tagCalls(client: () => TagClient): TagCalls {
  const read = async (ResourceName: string) => {
    try {
      const { TagList } = await client().listTagsForResource({ ResourceName });
      return tagsOfList(TagList, "Key", "Value");
    } catch (error) {
      throw mapToStandardError(error);
    }
  };
  return {
    read,
    write: async (ResourceName, wanted) => {
      const current = await read(ResourceName);
      try {
        await replaceTags(current, wanted, {
          untag: (TagKeys) =>
            client().removeTagsFromResource({ ResourceName, TagKeys }),
          tag: (tags) =>
            client().addTagsToResource({
              ResourceName,
              Tags: tagList(tags, "Key", "Value") ?? [],
            }),
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },
  };
}
