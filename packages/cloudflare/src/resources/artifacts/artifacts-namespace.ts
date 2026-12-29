import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  values,
  type NamespaceJurisdiction,
} from "@notation/blueprints-cloudflare/artifacts/namespace";
import { accountId } from "src/api/client";
import { artifacts } from "src/api/artifacts";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";

type ArtifactsNamespaceKey = { AccountId: string; Namespace: string };

export type ArtifactsNamespaceSchema = {
  Key: ArtifactsNamespaceKey;
  CreateParams: ArtifactsNamespaceKey & {
    Jurisdiction?: NamespaceJurisdiction;
  };
  UpdateParams: {};
  ReadResult: {};
};

const artifactsNamespace = resource<ArtifactsNamespaceSchema>({
  type: "cloudflare/artifacts/ArtifactsNamespace",
  provider: "@notation/cloudflare/resources",
  deletes: false,
});

const artifactsNamespaceSchema = artifactsNamespace.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: (previous, desired) =>
      `CLOUDFLARE_ACCOUNT_ID is ${desired}, but this Artifacts namespace was created in the account ${previous}. A namespace can't move to another account. Set CLOUDFLARE_ACCOUNT_ID back to ${previous}. To deploy to the other account, first run \`notation destroy\` with the old account, or deploy to another stage.`,
    value: v.string(),
  },
  /**
   * 2 to 63 letters, digits, `.`, `_` and `-`. The name starts with a letter
   * or a digit, doesn't end with `-`, and has no `..`. It is part of the Git
   * remote URL of each repository in the namespace. Names that differ only by
   * case can't exist in the same account.
   */
  Namespace: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,61}[A-Za-z0-9._]$/,
        "An Artifacts namespace name must be 2 to 63 letters, digits, dots, underscores and hyphens, start with a letter or a digit, and not end with a hyphen.",
      ),
      // Cloudflare refuses every read and delete that has `..` in its path.
      v.check(
        (name) => !name.includes(".."),
        "An Artifacts namespace name can't have two dots in a row, because Cloudflare's API can't read or delete such a namespace.",
      ),
    ),
  },
  /** Where Cloudflare stores and processes the namespace's repositories. */
  Jurisdiction: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    default: "unrestricted",
    value: v.picklist(values.jurisdiction),
  },
} as const);

const keyRequest = (key: ArtifactsNamespaceKey) => ({
  account_id: key.AccountId,
  namespace: key.Namespace,
});

async function namespaceExists(key: ArtifactsNamespaceKey): Promise<boolean> {
  try {
    await artifacts.getNamespace(keyRequest(key));
    return true;
  } catch (error) {
    const known = matchError(error, artifacts.getNamespace);
    if (known?.kind === "not found") return false;
    throw mapToStandardError(error, { known });
  }
}

const alreadyExists = (key: ArtifactsNamespaceKey) =>
  `An Artifacts namespace named ${key.Namespace} already exists in the Cloudflare account ${key.AccountId}. Its name may differ in upper and lower case. Give this namespace another name.`;

/**
 * A Cloudflare Artifacts namespace, which groups Git repositories and sets
 * the jurisdiction of their data. Create fails when the account already has a
 * namespace with the name, in any case.
 *
 * Cloudflare can't change a namespace, so a change to a param needs a
 * replace. Plan and deploy refuse a replace unless both `--replace` and
 * `--override-loss-protection` name the namespace. They always refuse a
 * change of account. Cloudflare refuses to delete a namespace that has
 * repositories.
 *
 * Follows the blueprint `cloudflare/artifacts/namespace` at version 1.0.0.
 */
export const ArtifactsNamespace = artifactsNamespaceSchema.defineOperations({
  // Check for an existing namespace first. When the outcome of the create call
  // is unknown, such as after a timeout, deploy looks for a namespace with the
  // name and takes it over. Without the check, that namespace could be one
  // that existed before the call. The check misses a name that differs by
  // case, but the create call then fails.
  create: async (params) => {
    if (await namespaceExists(params)) throw new Error(alreadyExists(params));
    try {
      await artifacts.createNamespace({
        ...keyRequest(params),
        jurisdiction: params.Jurisdiction,
      });
    } catch (error) {
      const known = matchError(error, artifacts.createNamespace);
      // Throw a plain error, because deploy takes the namespace over after a
      // `ResourceAlreadyExistsError`. The namespace may belong to something
      // that notation doesn't manage.
      if (known?.kind === "already exists") {
        throw new Error(alreadyExists(params), { cause: error });
      }
      throw mapToStandardCreateError(error, { known });
    }
  },

  // Return only the key, and leave out the jurisdiction. Drift in an immutable
  // field plans a replace, and `rejectChange` isn't called for that replace.
  // Deploy would then delete a namespace that was created again outside
  // notation in another jurisdiction.
  read: async (key) => {
    if (!(await namespaceExists(key))) {
      throw new ResourceNotFoundError("Artifacts namespace was not found");
    }
    return { AccountId: key.AccountId, Namespace: key.Namespace };
  },

  delete: async (key) => {
    try {
      await artifacts.deleteNamespace(keyRequest(key));
    } catch (error) {
      const known = matchError(error, artifacts.deleteNamespace);
      if (known?.kind === "not found") return;
      // Cloudflare refuses to delete a namespace that has repositories.
      if (known && "code" in known && known.code === "10202") {
        throw new ResourceDeletionRefusedError(
          `The Artifacts namespace ${key.Namespace} in the Cloudflare account ${key.AccountId} still has repositories, and Cloudflare deletes only an empty namespace. Delete its repositories, then try again.`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
  },

  // This also guards the replace that a changed param forces, which
  // `rejectReplace` guards in other resources. `--override-loss-protection`
  // can't allow a change that `rejectReplace` refuses.
  rejectChange: (_previous, _desired, { replace, requested }) => {
    if (!replace) return undefined;
    const message =
      "Cloudflare can't change an Artifacts namespace, so a replace deletes it and creates an empty one. Cloudflare deletes only an empty namespace, so the replace fails while the namespace has repositories. To keep the repositories, leave the namespace as it is, and declare another one with a new ID and name.";
    // For a requested replace, the reconciler adds how to allow it.
    return requested
      ? message
      : `${message} To replace the namespace anyway, run \`notation plan\` with --replace and --override-loss-protection.`;
  },

  deriveParams: () => ({ AccountId: accountId() }),
});

export type ArtifactsNamespaceInstance = InstanceType<
  typeof ArtifactsNamespace
>;
