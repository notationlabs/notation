/** A resource's tags, by key. */
export type Tags = Record<string, string>;

/**
 * Returns the tags for a request that takes a list, or undefined without tags,
 * because some services refuse an empty list.
 */
export function tagList<K extends string, V extends string>(
  tags: Tags | undefined,
  key: K,
  value: V,
): Array<Record<K | V, string>> | undefined {
  const entries = Object.entries(tags ?? {});
  if (entries.length === 0) return undefined;
  return entries.map(
    ([name, text]) => ({ [key]: name, [value]: text }) as Record<K | V, string>,
  );
}

/** Returns the tags for a request that takes a map, or undefined without tags. */
export function tagMap(tags: Tags | undefined): Tags | undefined {
  return tags && Object.keys(tags).length > 0 ? tags : undefined;
}

/**
 * Returns the tags of a response's list. Leaves out the keys that start with
 * `aws:`, which only AWS can set and remove.
 */
export function tagsOfList<K extends string, V extends string>(
  list:
    | readonly { [name in K | V]?: string | null | undefined }[]
    | null
    | undefined,
  key: K,
  value: V,
): Tags {
  return Object.fromEntries(
    (list ?? []).flatMap((entry) => {
      const name = entry[key];
      return name == null || name.startsWith("aws:")
        ? []
        : [[name, entry[value] ?? ""]];
    }),
  );
}

/**
 * Returns the tags for the create of an EC2 resource, or undefined without
 * tags. EC2 needs the type of the resource next to them.
 */
export function tagSpecifications<T extends string>(
  tags: Tags | undefined,
  ResourceType: T,
) {
  const Tags = tagList(tags, "Key", "Value");
  return Tags && [{ ResourceType, Tags }];
}

/** Returns the tags of a response's map, without the keys that AWS sets. */
export function tagsOfMap(
  map: Record<string, string | null | undefined> | null | undefined,
): Tags {
  return Object.fromEntries(
    Object.entries(map ?? {}).flatMap(([name, value]) =>
      name.startsWith("aws:") ? [] : [[name, value ?? ""]],
    ),
  );
}

/** Reads all pages of a resource's tags. Throws if a page comes again. */
export async function allTags(
  page: (token: string | undefined) => Promise<{
    tags: Tags;
    next?: string | null;
  }>,
): Promise<Tags> {
  const tags: Tags = {};
  const tokens = new Set<string>();
  let token: string | undefined;
  do {
    const result = await page(token);
    Object.assign(tags, result.tags);
    token = result.next || undefined;
    if (token && tokens.has(token)) {
      throw new Error("The list of tags returned the same page again");
    }
    if (token) tokens.add(token);
  } while (token);
  return tags;
}

/**
 * Makes a resource's tags equal to `wanted`. Removes tags before it adds any,
 * so that the resource stays within the service's limit.
 */
export async function replaceTags(
  current: Tags,
  wanted: Tags,
  calls: {
    untag: (keys: string[]) => Promise<unknown>;
    tag: (tags: Tags) => Promise<unknown>;
  },
): Promise<void> {
  const removed = Object.keys(current).filter(
    (name) => !Object.hasOwn(wanted, name),
  );
  const changed = Object.entries(wanted).filter(
    ([name, value]) => !Object.hasOwn(current, name) || current[name] !== value,
  );
  if (removed.length > 0) await calls.untag(removed);
  if (changed.length > 0) await calls.tag(Object.fromEntries(changed));
}

/**
 * Returns the ARN or ID that the tag calls take. Throws if a read didn't return
 * it, because a call without it could change the tags of something else.
 */
export function tagTarget(
  value: string | null | undefined,
  name: string,
): string {
  if (!value) {
    throw new Error(`The read returned no ${name}, which the tag calls need`);
  }
  return value;
}
