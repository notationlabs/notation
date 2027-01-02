import { findEntry } from "@notation/resource";

export { findEntry };

type Page<T> = {
  entries: readonly T[] | null | undefined;
  info:
    | {
        per_page?: number;
        total_count?: number;
        total_pages?: number;
      }
    | null
    | undefined;
};

/**
 * Finds the resource with the `wanted` key in a list that has numbered pages,
 * as `findEntry` does.
 *
 * An entry moves to an earlier page when one before it is deleted, so a search
 * can miss it. Deploy would create a missing resource again, so a search of
 * several pages that finds nothing is made a second time.
 */
export async function findInPages<T>(
  page: (number: number) => Promise<Page<T>>,
  keyOf: (entry: T) => unknown[],
  wanted: unknown[],
  options?: Parameters<typeof findEntry>[3],
): Promise<T | undefined> {
  let several = false;
  const search = () =>
    findEntry(
      async (token) => {
        const number = Number(token ?? 1);
        const { entries, info } = await page(number);
        const pages = pagesOf(info);
        // The list can also shrink to one page during the search.
        several ||= pages > 1 || number > 1;
        return { entries, next: number < pages ? String(number + 1) : null };
      },
      keyOf,
      wanted,
      options,
    );
  const found = await search();
  return found ?? (several ? search() : undefined);
}

function pagesOf(info: Page<unknown>["info"]): number {
  const pages =
    info?.total_pages ??
    (info?.total_count !== undefined && info.per_page
      ? Math.ceil(info.total_count / info.per_page)
      : undefined);
  if (pages === undefined) {
    throw new Error("Cloudflare didn't say how many pages the list has");
  }
  return pages;
}
