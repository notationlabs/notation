type Page<T> = {
  entries: readonly T[] | null | undefined;

  /** The token of the next page, if there is one. */
  next?: string | null;

  /** Whether the list has entries after this page. */
  more?: boolean | null;

  /** The keys of the resources of other kinds, which share the same names. */
  others?: unknown[][];
};

/**
 * Finds the resource with the `wanted` key in the pages of a list. Returns
 * undefined if it isn't on any page.
 *
 * Throws if the entries can't show whether the resource exists: several have the
 * key, one has it in another case, a resource of another kind has it, or the
 * list has more entries but no token for them. Some services store a name in
 * lower case. Deploy would create a resource again if it took that one for
 * missing.
 */
export async function findEntry<T>(
  page: (token: string | undefined) => Promise<Page<T>>,
  keyOf: (entry: T) => unknown[],
  wanted: unknown[],
): Promise<T | undefined> {
  const sameKey = (key: unknown[], normal: (part: unknown) => string) =>
    wanted.every((part, i) => normal(part) === normal(key[i]));
  const same = (entry: T, normal: (part: unknown) => string) =>
    sameKey(keyOf(entry), normal);
  const lowerCase = (part: unknown) => String(part).toLowerCase();
  let otherCase: T | undefined;
  let otherKind: unknown[] | undefined;
  const tokens = new Set<string>();
  let token: string | undefined;
  let incomplete = false;
  do {
    const { entries, next, more, others } = await page(token);
    const found = (entries ?? []).filter((entry) => same(entry, String));
    if (found.length > 1) {
      throw new Error(
        `Found ${found.length} resources for ${wanted.join(", ")}`,
      );
    }
    if (found.length === 1) return found[0];
    otherCase ??= entries?.find((entry) => same(entry, lowerCase));
    otherKind ??= others?.find((key) => sameKey(key, lowerCase));
    token = next || undefined;
    if (token && tokens.has(token)) {
      throw new Error("The list returned the same page again");
    }
    if (token) tokens.add(token);
    incomplete = Boolean(more) && !token;
  } while (token);
  if (otherKind) {
    throw new Error(
      `A resource of another kind has the key ${otherKind.join(", ")}`,
    );
  }
  if (otherCase) {
    throw new Error(
      `The service stores ${wanted.join(", ")} as ${keyOf(otherCase).join(", ")}. Use that form`,
    );
  }
  if (incomplete) {
    throw new Error(
      `The list has more entries than it returned, and ${wanted.join(", ")} isn't among those`,
    );
  }
  return undefined;
}
