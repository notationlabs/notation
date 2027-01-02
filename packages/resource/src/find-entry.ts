type Page<T> = {
  entries: readonly T[] | null | undefined;

  /** The token of the next page, if there is one. */
  next?: string | null;

  /** Whether the list has entries after this page. */
  more?: boolean | null;

  /** The keys of the resources of other kinds, which share the same names. */
  others?: unknown[][];

  /** What the call couldn't read, without the resources that don't exist. */
  failures?: unknown[];
};

type FindOptions = {
  /**
   * Throws if an answer has no list at all. Without it, such an answer counts
   * as an empty list, as at AWS. `null` always counts as an empty list.
   */
  needsList?: boolean;

  /**
   * The positions in the key of the parts that the request sent, such as the
   * parent's. They are the same for every entry. So an entry that differs only
   * in them is the wanted one, with the part in another form, such as an ID
   * instead of a name.
   */
  sent?: number[];
};

/**
 * Finds the resource with the `wanted` key in the pages of a list. Returns
 * undefined if it isn't on any page.
 *
 * Throws if the entries can't show whether the resource exists: several have the
 * key, one has it in another case or form, a resource of another kind has it,
 * the call couldn't read something, or the list has more entries but no token for them. Some services store a name in
 * lower case. Deploy would create a resource again if it took that one for
 * missing.
 */
export async function findEntry<T>(
  page: (token: string | undefined) => Promise<Page<T>>,
  keyOf: (entry: T) => unknown[],
  wanted: unknown[],
  { needsList, sent = [] }: FindOptions = {},
): Promise<T | undefined> {
  const sameKey = (key: unknown[], normal: (part: unknown) => string) =>
    wanted.every((part, i) => normal(part) === normal(key[i]));
  const ownParts = wanted.flatMap((_, i) => (sent.includes(i) ? [] : [i]));
  const sameOwnParts = (entry: T) =>
    ownParts.length > 0 &&
    ownParts.every((i) => lowerCase(keyOf(entry)[i]) === lowerCase(wanted[i]));
  const same = (entry: T, normal: (part: unknown) => string) =>
    sameKey(keyOf(entry), normal);
  const lowerCase = (part: unknown) => String(part).toLowerCase();
  let otherForm: T | undefined;
  let otherKind: unknown[] | undefined;
  const failed: unknown[] = [];
  const tokens = new Set<string>();
  let token: string | undefined;
  let incomplete = false;
  do {
    const { entries, next, more, others, failures = [] } = await page(token);
    if (needsList && entries === undefined) {
      throw new Error(
        `The answer has no list, so it can't show whether ${wanted.join(", ")} exists`,
      );
    }
    const found = (entries ?? []).filter((entry) => same(entry, String));
    if (found.length > 1) {
      throw new Error(
        `Found ${found.length} resources for ${wanted.join(", ")}`,
      );
    }
    if (found.length === 1) return found[0];
    otherForm ??= entries?.find(
      (entry) => same(entry, lowerCase) || sameOwnParts(entry),
    );
    otherKind ??= others?.find((key) => sameKey(key, lowerCase));
    failed.push(...failures);
    token = next || undefined;
    if (token && tokens.has(token)) {
      throw new Error("The list returned the same page again");
    }
    if (token) tokens.add(token);
    incomplete = Boolean(more) && !token;
  } while (token);
  if (failed.length) {
    throw new Error(
      `Can't read ${wanted.join(", ")}: ${JSON.stringify(failed)}`,
    );
  }
  if (otherKind) {
    throw new Error(
      `A resource of another kind has the key ${otherKind.join(", ")}`,
    );
  }
  if (otherForm) {
    throw new Error(
      `The service stores ${wanted.join(", ")} as ${keyOf(otherForm).join(", ")}. Use that form if it is the same resource, or else another value`,
    );
  }
  if (incomplete) {
    throw new Error(
      `The list has more entries than it returned, and ${wanted.join(", ")} isn't among those`,
    );
  }
  return undefined;
}
