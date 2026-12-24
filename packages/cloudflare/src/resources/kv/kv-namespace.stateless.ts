import {
  ResourceNotFoundError,
  ResourceOperationPendingError,
  stateless,
  validateParams,
} from "@notation/resource";
import { findByTitle } from "./find-namespace";
import { KVNamespace } from "./kv-namespace";

/** Adopts the namespace with this title, including values created outside Notation. */
export const StatelessKVNamespace = stateless(KVNamespace, {
  config: ["Title"],
  async deploy(resource, context) {
    const params = await resource.getParams();
    await validateParams(resource, params, "deploy");
    const { AccountId, Title } = params;

    async function read(createdId?: string) {
      const found = await findByTitle(AccountId, Title);

      if (!found) return undefined;

      if (createdId !== undefined && found.id !== createdId) {
        throw new Error(
          `The title ${Title} now belongs to a different namespace`,
        );
      }

      const key = { AccountId, NamespaceId: found.id };
      const result = await resource.read(key).catch((error) => {
        if (createdId === undefined || !ResourceNotFoundError.is(error)) {
          throw error;
        }
      });

      if (!result) return undefined;

      const live = resource.toResult(result);

      if (live.Title !== Title) throw new Error("Lookup mismatch: Title");

      return { ...key, Title: live.Title };
    }

    const existing = await context.until(read);

    if (existing) return existing;

    const created = await context.change("create", (operation) =>
      resource.create(params, operation),
    );

    return context.until(async () => {
      const namespace = await read(created.NamespaceId);

      if (!namespace) {
        throw new ResourceOperationPendingError(
          `Waiting for KV namespace ${Title}`,
          { retryAfterMs: 1000 },
        );
      }

      return namespace;
    });
  },
});
