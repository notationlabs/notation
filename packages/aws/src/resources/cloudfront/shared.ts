import { errorMetadata } from "@notation/blueprints-core";
import { ResourceOperationPendingError } from "@notation/resource";
import { change, readOrMissing } from "src/resources/utils/calls";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { cloudFrontClient } from "./client";

/**
 * Returns the error that makes deploy read the resource and try again, if
 * CloudFront refused the ETag of a request. `what` names the resource.
 */
export const changedSince = (error: unknown, what: string) =>
  errorMetadata(error)?.code === "PreconditionFailed"
    ? new ResourceOperationPendingError(
        `The ${what} changed after deploy read it`,
        { retryAfterMs: 2_000, cause: error },
      )
    : undefined;

/** Reads the tags of a resource by its ARN. `name` is that of its class. */
export async function readTags(name: string, Resource: string): Promise<Tags> {
  const { Tags } = await readOrMissing(name, () =>
    cloudFrontClient().listTagsForResource({ Resource }),
  );
  return tagsOfList(Tags?.Items, "Key", "Value");
}

export async function setTags(
  name: string,
  Resource: string,
  wanted: Tags,
): Promise<void> {
  const cloudFront = cloudFrontClient();
  const current = await readTags(name, Resource);
  await change(() =>
    replaceTags(current, wanted, {
      untag: (Items) =>
        cloudFront.untagResource({ Resource, TagKeys: { Items } }),
      tag: (tags) =>
        cloudFront.tagResource({
          Resource,
          Tags: { Items: tagList(tags, "Key", "Value") ?? [] },
        }),
    }),
  );
}
