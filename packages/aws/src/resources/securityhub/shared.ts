import { matchError } from "@notation/blueprints-core";
import { ResourceNotFoundError } from "@notation/resource";
import { securityHubClient } from "src/resources/securityhub/client";
import { change } from "src/resources/utils/calls";
import { mapToStandardError } from "src/resources/utils/errors";
import { replaceTags, tagsOfMap, type Tags } from "src/resources/utils/tags";

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Whether AWS says that Security Hub CSPM is off in this region. Everything in
 * it is then gone. The code alone doesn't say so, because AWS also uses it for
 * an account without permission.
 */
const isOff = (error: unknown) =>
  matchError(error)?.code === "InvalidAccessException" &&
  /not subscribed to AWS Security Hub/i.test(messageOf(error));

export const isMissing = (error: unknown) =>
  matchError(error)?.kind === "not found" || isOff(error);

/** Makes a read. Throws the error for a missing resource if it is gone. */
export async function hubRead<T>(
  name: string,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (!isMissing(error)) throw mapToStandardError(error);
    throw new ResourceNotFoundError(`${name} was not found`, { cause: error });
  }
}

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
    const result = await hubRead(name, () => page(token));
    entries.push(...(result.entries ?? []));
    token = result.next || undefined;
    if (token && tokens.has(token)) {
      throw new Error(`The list for ${name} returned the same page again`);
    }
    if (token) tokens.add(token);
  } while (token);
  return entries;
}

export const keptSetting = (type: string, param: string) =>
  `AWS doesn't document how an update removes ${param} from a ${type}. Set the value that you want instead.`;

export const readTags = (name: string, ResourceArn: string): Promise<Tags> =>
  hubRead(name, async () => {
    const output = await securityHubClient().listTagsForResource({
      ResourceArn,
    });
    return tagsOfMap(output.Tags);
  });

export async function setTags(
  name: string,
  ResourceArn: string,
  wanted: Tags = {},
): Promise<void> {
  const client = securityHubClient();
  const current = await readTags(name, ResourceArn);
  await change(() =>
    replaceTags(current, wanted, {
      untag: (TagKeys) => client.untagResource({ ResourceArn, TagKeys }),
      tag: (Tags) => client.tagResource({ ResourceArn, Tags }),
    }),
  );
}
