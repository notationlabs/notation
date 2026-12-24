import { mapToStandardError } from "src/api/errors";
import { kv } from "src/api/kv";

/** The largest page that Cloudflare accepts for the namespace list. */
const LIST_PAGE_SIZE = 1000;

/** Returns `undefined` if the account has no namespace with the title. */
export async function findByTitle(account: string, title: string) {
  let match: { id: string } | undefined;
  for (let page = 1; ; page++) {
    let namespaces;
    try {
      ({ result: namespaces } = await kv.listNamespaces({
        account_id: account,
        page,
        per_page: LIST_PAGE_SIZE,
        order: "id",
        direction: "asc",
      }));
    } catch (error) {
      throw mapToStandardError(error);
    }

    for (const namespace of namespaces) {
      if (namespace.title !== title) continue;

      if (match) throw new Error(`Ambiguous title: ${title}`);

      match = namespace;
    }

    if (namespaces.length < LIST_PAGE_SIZE) return match;
  }
}
