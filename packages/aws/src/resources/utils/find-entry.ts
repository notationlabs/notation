type Page<T> = {
  entries: readonly T[] | null | undefined;

  /** The token of the next page, if there is one. */
  next?: string | null;
};

/**
 * Finds the resource with the `wanted` key in the pages of a list. Returns
 * undefined if it isn't on any page.
 *
 * Throws if the entries can't show whether the resource exists: several have the
 * key, or one has it in another case. Some services store a name in lower case.
 * Deploy would create a resource again if it took that one for missing.
 */
export async function findEntry<T>(
  page: (token: string | undefined) => Promise<Page<T>>,
  keyOf: (entry: T) => unknown[],
  wanted: unknown[],
): Promise<T | undefined> {
  const same = (entry: T, normal: (part: unknown) => string) => {
    const key = keyOf(entry);
    return wanted.every((part, i) => normal(part) === normal(key[i]));
  };
  let otherCase: T | undefined;
  const tokens = new Set<string>();
  let token: string | undefined;
  do {
    const { entries, next } = await page(token);
    const found = (entries ?? []).filter((entry) => same(entry, String));
    if (found.length > 1) {
      throw new Error(
        `Found ${found.length} resources for ${wanted.join(", ")}`,
      );
    }
    if (found.length === 1) return found[0];
    otherCase ??= entries?.find((entry) =>
      same(entry, (part) => String(part).toLowerCase()),
    );
    token = next || undefined;
    if (token && tokens.has(token)) {
      throw new Error("The list returned the same page again");
    }
    if (token) tokens.add(token);
  } while (token);
  if (otherCase) {
    throw new Error(
      `The service stores ${wanted.join(", ")} as ${keyOf(otherCase).join(", ")}. Use that form`,
    );
  }
  return undefined;
}
