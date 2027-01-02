import {
  ResourceDeletionRefusedError,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { mapToStandardError } from "src/resources/utils/errors";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { bedrockClient } from "./client";

export type Context = ResourceOperationContext | undefined;

/** How many reads can still show a resource as it was before an update. */
const STALE_READS = 3;

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const waitsOf = (context: Context) => Number(context?.waits ?? 0);

/** Makes a read. Returns undefined if Bedrock has nothing with the key. */
export async function readOrMissing<Output>(
  read: () => Promise<Output>,
): Promise<Output | undefined> {
  try {
    return await read();
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

/** Goes through the pages of a list. */
export async function allPages<Entry>(
  page: (nextToken: string | undefined) => Promise<{
    entries: Entry[] | undefined;
    nextToken?: string;
  }>,
): Promise<Entry[]> {
  const entries: Entry[] = [];
  const tokens = new Set<string>();
  let token: string | undefined;
  do {
    try {
      const result = await page(token);
      entries.push(...(result.entries ?? []));
      token = result.nextToken || undefined;
    } catch (error) {
      throw mapToStandardError(error);
    }
    if (token && tokens.has(token)) {
      throw new Error("A list of Bedrock returned the same page again");
    }
    if (token) tokens.add(token);
  } while (token);
  return entries;
}

/**
 * Throws if a name is taken. AWS assigns the ARN, so the name is all that shows
 * that an interrupted create made the resource, or that it is someone else's.
 */
export function refuseTakenName(
  kind: string,
  name: string,
  names: (string | undefined)[],
): void {
  if (!names.includes(name)) return;
  throw new Error(
    `Refusing to take over an existing ${kind} named ${name}. Choose another name. If an interrupted deploy made it, delete it in Bedrock and deploy again.`,
  );
}

const justCreated = new Set<string>();

/** Remembers that this process created the resource. Returns the ARN. */
export function created(arn: string): string {
  justCreated.add(arn);
  return arn;
}

/**
 * Whether a read belongs to an operation that waits for the resource, such as
 * its create. A failure must then stop deploy. In any other read, a failure is
 * from an earlier deploy, and this one can repair it.
 */
export function isAwaited(arn: string, context: Context): boolean {
  const isNew = justCreated.delete(arn);
  return isNew || context !== undefined;
}

/** The error that waits for an update that Bedrock has accepted. */
export const updateSent = (
  what: string,
  context: Context,
  lastChange: Date | undefined,
) =>
  waiting(`Bedrock to update ${what}`, context, {
    sentAt: waitsOf(context),
    before: stamp(lastChange),
  });

export const isSent = (context: Context) => context?.sentAt !== undefined;

/** Whether a read after an update can still show the state from before it. */
export const isStale = (context: Context, lastChange: Date | undefined) =>
  isSent(context) &&
  context?.before === stamp(lastChange) &&
  waitsOf(context) - Number(context?.sentAt) <= STALE_READS;

// The context has to be JSON.
const stamp = (date: Date | undefined) =>
  date ? new Date(date).toISOString() : "";

export async function readTags(arn: string): Promise<Tags> {
  const bedrock = bedrockClient();
  try {
    const { tags } = await bedrock.listTagsForResource({ resourceARN: arn });
    return tagsOfList(tags, "key", "value");
  } catch (error) {
    throw mapToStandardError(error, {
      known: matchError(error, bedrock.listTagsForResource),
    });
  }
}

/** Makes the tags of a resource equal to `wanted`. */
export async function writeTags(arn: string, wanted: Tags = {}): Promise<void> {
  const bedrock = bedrockClient();
  const current = await readTags(arn);
  try {
    await replaceTags(current, wanted, {
      untag: (tagKeys) => bedrock.untagResource({ resourceARN: arn, tagKeys }),
      tag: (tags) =>
        bedrock.tagResource({
          resourceARN: arn,
          tags: tagList(tags, "key", "value") ?? [],
        }),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/** Deletes a resource once, and waits until a read no longer finds it. */
export async function deleteAndWait<Live>(
  what: string,
  context: Context,
  calls: {
    /** Returns undefined if the resource doesn't exist. */
    read: () => Promise<Live | undefined>;
    /** What Bedrock has to finish before it can accept the delete. */
    busy: (live: Live) => string | undefined;
    remove: (live: Live) => Promise<unknown>;
  },
): Promise<void> {
  await keepContext(context, async () => {
    const live = await calls.read();
    if (!live) return;
    if (context?.deleted) throw waiting(`Bedrock to delete ${what}`, context);
    const busy = calls.busy(live);
    if (busy) throw waiting(busy, context);
    try {
      await calls.remove(live);
    } catch (error) {
      const known = matchError(error);
      if (known?.kind === "not found") return;
      if (known?.kind === "refused") {
        throw new ResourceDeletionRefusedError(
          `Bedrock refused to delete ${what}: ${messageOf(error)} Remove what uses it, then try again.`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
    throw waiting(`Bedrock to delete ${what}`, context, { deleted: true });
  });
}
