import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  values,
  type NamespaceJurisdiction,
} from "@notation/blueprints-cloudflare/kv/namespace";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { kv } from "src/api/kv";
import { refuseReplace } from "src/resources/refuse-replace";

export type KVNamespaceSchema = {
  Key: { AccountId: string; NamespaceId: string };
  CreateParams: {
    AccountId: string;
    Title: string;
    Jurisdiction?: NamespaceJurisdiction;
  };
  UpdateParams: { Title: string };
  ReadResult: {};
};

const kvNamespace = resource<KVNamespaceSchema>({
  type: "cloudflare/kv/KVNamespace",
  provider: "@notation/cloudflare/resources",
  findOnRecoveryOnly: true,
});

const recreateSteps =
  "To make this change, remove the namespace from your code and deploy, then add it back and deploy again.";

const kvNamespaceSchema = kvNamespace.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: (previous, desired) =>
      `CLOUDFLARE_ACCOUNT_ID is ${desired}, but this KV namespace was created in the account ${previous}. A namespace can't move to another account, and replacing it would delete its keys. Set CLOUDFLARE_ACCOUNT_ID back to ${previous}. To deploy to the other account, first run \`notation destroy\` with the old account, or deploy to another stage.`,
    value: v.string(),
  },
  NamespaceId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The namespace's name, 1 to 512 Unicode code points. An emoji such as
   * `😀` counts as 1, and a family emoji of 3 emoji joined by 2 zero-width
   * joiners as 5. It must be unique in the account, in any jurisdiction.
   * Titles that differ only by case are different titles.
   */
  Title: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.minLength(1),
      v.check(
        (title) => [...title].length <= 512,
        "A KV namespace title can be at most 512 Unicode code points",
      ),
    ),
  },
  /** Keeps the namespace's data in the jurisdiction. */
  Jurisdiction: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    rejectReplace: (previous, desired) =>
      `The jurisdiction of this KV namespace is ${previous ?? "not set"}, and the code sets it to ${desired ?? "nothing"}. Cloudflare sets the jurisdiction only when it creates a namespace, so the change would replace the namespace and delete its keys. ${recreateSteps}`,
    value: v.picklist(values.jurisdiction),
  },
} as const);

const titleTakenMessage = (account: string, title: string) =>
  `The Cloudflare account ${account} already has a KV namespace titled ${JSON.stringify(title)}. Give this namespace another title, or delete the other namespace if you no longer need it. If a previous deploy failed partway, the namespace may be the one it made, so check it before you delete it.`;

/** The largest page that Cloudflare accepts for the namespace list. */
const LIST_PAGE_SIZE = 1000;

/** Returns `undefined` if the account has no namespace with the title. */
async function findByTitle(account: string, title: string) {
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

const keyRequest = (key: KVNamespaceSchema["Key"]) => ({
  account_id: key.AccountId,
  namespace_id: key.NamespaceId,
});

/**
 * A Workers KV namespace. Create fails when the account has a namespace with
 * the title, in any jurisdiction. Delete deletes the namespace and its keys.
 *
 * Follows the blueprint `cloudflare/kv/namespace` at version 2.1.0.
 */
export const KVNamespace = kvNamespaceSchema.defineOperations({
  // Check the title first, so that `find` doesn't adopt a namespace that
  // existed before. This only holds if the attempt reached the check. If the
  // process stops before it, `find` can still match an existing namespace by
  // title. The check's errors go to `mapToStandardError`, not the create's
  // mapper, because the create call hasn't been made when the check throws.
  create: async (params) => {
    if (await findByTitle(params.AccountId, params.Title)) {
      throw new Error(titleTakenMessage(params.AccountId, params.Title));
    }
    try {
      const namespace = await kv.createNamespace({
        account_id: params.AccountId,
        title: params.Title,
        jurisdiction: params.Jurisdiction,
      });
      return { NamespaceId: namespace.id };
    } catch (error) {
      // A plain error, so that deploy doesn't take the namespace over. The
      // namespace may belong to something that notation doesn't manage.
      const known = matchError(error, kv.createNamespace);
      if (known?.kind === "already exists") {
        throw new Error(titleTakenMessage(params.AccountId, params.Title), {
          cause: error,
        });
      }
      throw mapToStandardCreateError(error, { known });
    }
  },

  find: async (params) => {
    const namespace = await findByTitle(params.AccountId, params.Title);
    if (!namespace) {
      throw new ResourceNotFoundError("No KV namespace has the title");
    }
    return { NamespaceId: namespace.id };
  },

  read: async (key) => {
    try {
      const namespace = await kv.getNamespace(keyRequest(key));
      // The read leaves out the jurisdiction. It is immutable, and drift in
      // an immutable field plans a replace without calling `rejectReplace`.
      // If Cloudflare reported the jurisdiction differently from how it was
      // sent, the replace would delete the namespace and its keys.
      return {
        AccountId: key.AccountId,
        NamespaceId: key.NamespaceId,
        Title: namespace.title,
      };
    } catch (error) {
      const known = matchError(error, kv.getNamespace);
      if (known?.kind !== "not found") {
        throw mapToStandardError(error, { known });
      }
    }
    throw new ResourceNotFoundError("KV namespace was not found");
  },

  // Title is the only param that an update can change.
  update: async (key, patch) => {
    try {
      await kv.updateNamespace({ ...keyRequest(key), title: patch.Title });
    } catch (error) {
      const known = matchError(error, kv.updateNamespace);
      if (known?.kind === "already exists") {
        throw new Error(titleTakenMessage(key.AccountId, patch.Title), {
          cause: error,
        });
      }
      throw mapToStandardError(error, { known });
    }
  },

  delete: async (key) => {
    try {
      await kv.deleteNamespace(keyRequest(key));
    } catch (error) {
      const known = matchError(error, kv.deleteNamespace);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },

  rejectChange: refuseReplace(
    "Replacing this KV namespace would delete it and its keys.",
  ),

  deriveParams: () => ({ AccountId: accountId() }),
});

export type KVNamespaceInstance = InstanceType<typeof KVNamespace>;
