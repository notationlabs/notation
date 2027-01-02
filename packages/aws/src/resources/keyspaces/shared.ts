import * as v from "valibot";
import { callsByCode } from "src/resources/utils/calls-by-code";
import {
  allTags,
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { keyspacesClient } from "./client";

/** The name of a keyspace, a table or a column. */
export const keyspacesName = v.pipe(
  v.string(),
  v.regex(
    /^[a-zA-Z0-9][a-zA-Z0-9_]{0,47}$/,
    "Expected 1 to 48 letters, digits and _, starting with a letter or a digit",
  ),
);

export const regionName = v.pipe(
  v.string(),
  v.minLength(2),
  v.maxLength(25),
  v.regex(/^[a-z]+(-[a-z]+)+-\d+$/, "Expected a Region such as us-east-1"),
);

// AWS documents HTTP 400 for errors that its API model gives another status.
const kinds = {
  AccessDeniedException: "permission",
  InternalServerException: "retry",
  ResourceNotFoundException: "not found",
  ServiceQuotaExceededException: "quota",
  ValidationException: "invalid input",
} as const;

/** Makes calls in which a conflict is a change that Keyspaces refuses. */
export const calls = callsByCode({ ...kinds, ConflictException: "refused" });

/** Makes a create, in which a conflict means that the name is taken. */
export const { create } = callsByCode({
  ...kinds,
  ConflictException: "already exists",
});

/** Returns the tags for a request, or undefined without tags. */
export const keyspacesTags = (tags: Tags | undefined) =>
  tagList(tags, "key", "value");

export const liveTags = (resourceArn: string): Promise<Tags> =>
  allTags(async (nextToken) => {
    const page = await calls.change(() =>
      keyspacesClient().listTagsForResource({ resourceArn, nextToken }),
    );
    return {
      tags: tagsOfList(page.tags, "key", "value"),
      next: page.nextToken,
    };
  });

/** Makes the tags of a resource equal to `wanted`. */
export async function updateTags(
  resourceArn: string,
  wanted: Tags | undefined,
): Promise<void> {
  const live = await liveTags(resourceArn);
  const entries = (tags: Tags) =>
    Object.entries(tags).map(([key, value]) => ({ key, value }));
  await calls.change(() =>
    replaceTags(live, wanted ?? {}, {
      untag: (names) =>
        keyspacesClient().untagResource({
          resourceArn,
          tags: entries(live).filter(({ key }) => names.includes(key)),
        }),
      tag: (tags) =>
        keyspacesClient().tagResource({ resourceArn, tags: entries(tags) }),
    }),
  );
}
