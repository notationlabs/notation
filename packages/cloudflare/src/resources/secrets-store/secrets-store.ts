import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { secretsStore } from "src/api/secrets-store";

/** The name that the dashboard gives the store it creates. */
const DEFAULT_STORE_NAME = "default_secrets_store";

export type SecretsStoreSchema = {
  Key: { AccountId: string; StoreId: string };
  CreateParams: { AccountId: string };
  UpdateParams: {};
  ReadResult: {};
};

const secretsStoreResource = resource<SecretsStoreSchema>({
  type: "cloudflare/secrets-store/SecretsStore",
  provider: "@notation/cloudflare/resources",
  deletes: false,
});

const secretsStoreSchema = secretsStoreResource.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  StoreId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
} as const);

// An account has at most one store, so the store is on the first page of the
// list.
async function adoptStore(account: string) {
  try {
    const { result } = await secretsStore.listStores({ account_id: account });
    const [store] = result;
    return store && { StoreId: store.id };
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/**
 * The account's Secrets Store. Cloudflare allows one per account, and every
 * app and stage in the account shares it. Create adopts the store if there
 * is one, and otherwise creates one with the name that the dashboard uses.
 * Delete leaves the store, because other apps and stages may use it.
 *
 * Follows the blueprint `cloudflare/secrets-store/store` at version 1.3.1.
 */
export const SecretsStore = secretsStoreSchema.defineOperations({
  create: async (params) => {
    const adopted = await adoptStore(params.AccountId);
    if (adopted) return adopted;
    try {
      const store = await secretsStore.createStore({
        account_id: params.AccountId,
        name: DEFAULT_STORE_NAME,
      });
      return { StoreId: store.id };
    } catch (error) {
      const known = matchError(error, secretsStore.createStore);
      // The account has a store, which another deploy created after the
      // list.
      if (known?.kind === "quota") {
        const raced = await adoptStore(params.AccountId);
        if (raced) return raced;
      }
      throw mapToStandardCreateError(error, { known });
    }
  },

  // A create with an unknown outcome made the account's store, or nothing.
  find: async (params) => {
    const adopted = await adoptStore(params.AccountId);
    if (!adopted) {
      throw new ResourceNotFoundError("The account has no Secrets Store");
    }
    return adopted;
  },

  read: async (key) => {
    try {
      await secretsStore.getStore({
        account_id: key.AccountId,
        store_id: key.StoreId,
      });
      return key;
    } catch (error) {
      const known = matchError(error, secretsStore.getStore);
      if (known?.kind !== "not found") {
        throw mapToStandardError(error, { known });
      }
    }
    throw new ResourceNotFoundError("Secrets Store was not found");
  },

  delete: async () => {},

  deriveParams: () => ({ AccountId: accountId() }),
});

export type SecretsStoreInstance = InstanceType<typeof SecretsStore>;
