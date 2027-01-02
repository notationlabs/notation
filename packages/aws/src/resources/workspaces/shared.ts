import { workSpacesClient } from "src/resources/workspaces/client";
import { change, readOrMissing } from "src/resources/utils/calls";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";

/** How often the state before a change can still show after it. */
export const STALE_READS = 5;

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Returns the entries of all pages. Throws if a page comes again. */
export async function allEntries<T>(
  name: string,
  page: (
    token: string | undefined,
  ) => Promise<{ entries?: T[]; next?: string }>,
): Promise<T[]> {
  const entries: T[] = [];
  const tokens = new Set<string>();
  let token: string | undefined;
  do {
    const result = await readOrMissing(name, () => page(token));
    entries.push(...(result.entries ?? []));
    token = result.next || undefined;
    if (token && tokens.has(token)) {
      throw new Error(`The list for ${name} returned the same page again`);
    }
    if (token) tokens.add(token);
  } while (token);
  return entries;
}

/** Reads the tags of a WorkSpace or a directory. */
export const readTags = (name: string, ResourceId: string): Promise<Tags> =>
  readOrMissing(name, async () => {
    const output = await workSpacesClient().describeTags({ ResourceId });
    return tagsOfList(output.TagList, "Key", "Value");
  });

export async function setTags(
  name: string,
  ResourceId: string,
  wanted: Tags = {},
): Promise<void> {
  const client = workSpacesClient();
  const current = await readTags(name, ResourceId);
  await change(() =>
    replaceTags(current, wanted, {
      untag: (TagKeys) => client.deleteTags({ ResourceId, TagKeys }),
      tag: (tags) =>
        client.createTags({
          ResourceId,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}

/** Sets the IAM role of a WorkSpace or a directory, or removes it. */
export const setIamRole = (
  ResourceId: string,
  WorkspaceIamRoleArn: string | undefined,
) =>
  change(() =>
    workSpacesClient().modifyWorkspaceIamProperties(
      WorkspaceIamRoleArn
        ? { ResourceId, WorkspaceIamRoleArn }
        : { ResourceId, PropertiesToDelete: ["WORKSPACE_IAM_ROLE_ARN"] },
    ),
  );
