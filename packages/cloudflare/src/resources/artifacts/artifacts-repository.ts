// Checking level: standard

import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetRepositoryOutput } from "@notation/blueprints-cloudflare/artifacts";
import { artifacts } from "src/api/artifacts";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import {
  ArtifactsNamespace,
  type ArtifactsNamespaceInstance,
} from "./artifacts-namespace";

// The name of a deleted repository stays taken until Cloudflare has cleaned
// the repository up, which took less than 90 seconds in the blueprint's tests.
// Deploy makes 30 attempts by default, so it waits for about 2.5 minutes.
const NAME_TAKEN_RETRY_MS = 5_000;

type ArtifactsRepositoryKey = {
  AccountId: string;
  Namespace: string;
  RepositoryName: string;
};

export type ArtifactsRepositorySchema = {
  Key: ArtifactsRepositoryKey;
  CreateParams: ArtifactsRepositoryKey & {
    Description?: string;
    DefaultBranch?: string;
    ReadOnly?: boolean;
  };
  UpdateParams: {};
  ReadResult: { Remote: string };
};

export type ArtifactsRepositoryDependencies = {
  namespace: ArtifactsNamespaceInstance;
};

const artifactsRepository = resource<ArtifactsRepositorySchema>({
  type: "cloudflare/artifacts/ArtifactsRepository",
  provider: "@notation/cloudflare/resources",
  deletes: "commits and branches",
  // Cloudflare refuses to delete a namespace that has repositories.
  blocksDeleteOf: [ArtifactsNamespace.type],
});

const artifactsRepositorySchema = artifactsRepository.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  Namespace: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  /**
   * 1 to 256 letters, digits, `.`, `_` and `-`. The name starts with a letter
   * or a digit, and has no `..`. It is part of the repository's Git remote
   * URL. Names that differ only by case can't exist in the same namespace.
   */
  RepositoryName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/,
        "An Artifacts repository name must be 1 to 256 letters, digits, dots, underscores and hyphens, and start with a letter or a digit.",
      ),
      // Cloudflare refuses every read and delete that has `..` in its path.
      v.check(
        (name) => !name.includes(".."),
        "An Artifacts repository name can't have two dots in a row, because Cloudflare's API can't read or delete such a repository.",
      ),
    ),
  },
  /** At most 1,024 characters, without an unpaired surrogate. */
  Description: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(
      v.string(),
      // Cloudflare counts code points, so an emoji such as 😀 counts as one
      // character. Its `length` is 2.
      v.check(
        (description) => [...description].length <= 1024,
        "The description of an Artifacts repository can be at most 1,024 characters.",
      ),
      // Cloudflare stores an unpaired surrogate as three U+FFFD characters, and
      // only a replace can correct a description.
      v.regex(
        /^\P{Cs}*$/u,
        "The description of an Artifacts repository can't have an unpaired surrogate, such as half of an emoji.",
      ),
    ),
  },
  /**
   * The branch that Git checks out when it clones the repository. A new
   * repository has no branches, so the first push has to create this one.
   */
  DefaultBranch: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    default: "main",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/,
        "A default branch must be 1 to 256 letters, digits, dots, underscores, hyphens and slashes, and start with a letter or a digit.",
      ),
      // Cloudflare refuses `..` and a `/` or `.` at the end. It accepts the
      // rest, but Git refuses to create such a branch, so the repository's
      // HEAD would point to a branch that can't exist.
      v.check(
        (branch) =>
          branch !== "HEAD" &&
          !/\.\.|\/\/|\/\.|\.lock(\/|$)|[/.]$/.test(branch),
        "A default branch must be a branch name that Git accepts. It can't be HEAD, contain `..`, `//` or `/.`, end with `/` or `.`, or have a part that ends with `.lock`.",
      ),
    ),
  },
  /**
   * Marks the repository as read-only. Cloudflare still accepts a push that
   * uses a token with the `write` scope, so give readers a token with the
   * `read` scope.
   */
  ReadOnly: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    default: false,
    value: v.boolean(),
  },
  /** The HTTPS URL that Git clones from and pushes to. */
  Remote: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

const keyRequest = (key: ArtifactsRepositoryKey) => ({
  account_id: key.AccountId,
  namespace: key.Namespace,
  name: key.RepositoryName,
});

/**
 * Returns the repository with the name in any case, or `undefined` when there
 * is none.
 */
async function findRepository(
  key: ArtifactsRepositoryKey,
): Promise<GetRepositoryOutput | undefined> {
  try {
    return await artifacts.getRepository(keyRequest(key));
  } catch (error) {
    const known = matchError(error, artifacts.getRepository);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

/**
 * A Git repository in a Cloudflare Artifacts namespace. It is created without
 * commits. Create fails when the namespace already has a repository with the
 * name, in any case.
 *
 * Cloudflare can't change a repository, so a change to a param needs a
 * replace, which deletes the repository's content. Plan and deploy refuse a
 * replace unless both `--replace` and `--override-loss-protection` name the
 * repository. This includes a replace that is only needed because the
 * namespace is replaced. Removing the repository from code deletes it with
 * its content.
 *
 * Follows the blueprint `cloudflare/artifacts/repository` at version 1.2.0.
 */
export const ArtifactsRepository = artifactsRepositorySchema
  .defineOperations({
    // Check for an existing repository first. When the outcome of the create
    // call is unknown, such as after a timeout, deploy looks for a repository
    // with the name and takes it over. Without the check, that repository
    // could be one that existed before the call.
    create: async (params) => {
      const existing = await findRepository(params);
      if (existing) {
        throw new Error(
          `The Artifacts namespace ${params.Namespace} already has a repository named ${existing.name}, and names are unique ignoring case. Give this repository another name.`,
        );
      }
      try {
        await artifacts.createRepository({
          ...keyRequest(params),
          description: params.Description,
          default_branch: params.DefaultBranch,
          read_only: params.ReadOnly,
        });
      } catch (error) {
        const known = matchError(error, artifacts.createRepository);
        // The check found no repository, so the name most likely belongs to a
        // deleted one that Cloudflare is still cleaning up, such as the one
        // that this create replaces. The next attempt starts with the check
        // again, and fails if another repository has taken the name.
        if (known?.kind === "already exists") {
          throw new ResourceOperationPendingError(
            `Cloudflare hasn't released the name ${params.RepositoryName} of a deleted repository in the Artifacts namespace ${params.Namespace} yet.`,
            { retryAfterMs: NAME_TAKEN_RETRY_MS, cause: error },
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    // Leave out the description, the default branch and the read-only flag.
    // Drift in an immutable field plans a replace, and `rejectChange` isn't
    // called for that replace. Deploy would then delete the content of a
    // repository that was created again outside notation with other settings.
    read: async (key) => {
      const repository = await findRepository(key);
      if (!repository) {
        throw new ResourceNotFoundError("Artifacts repository was not found");
      }
      return {
        AccountId: key.AccountId,
        Namespace: key.Namespace,
        RepositoryName: key.RepositoryName,
        Remote: repository.remote,
      };
    },

    // The name stays taken for some seconds after the delete. `create` waits
    // for it. The namespace can be deleted at once.
    delete: async (key) => {
      try {
        await artifacts.deleteRepository(keyRequest(key));
      } catch (error) {
        const known = matchError(error, artifacts.deleteRepository);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    // This also guards the replaces that a changed param and a replaced
    // namespace force. `--override-loss-protection` can't allow a change that
    // `rejectReplace` refuses.
    rejectChange: (_previous, _desired, { replace, requested }) => {
      if (!replace) return undefined;
      const message =
        "Cloudflare can't change an Artifacts repository or move it to another namespace, so a replace deletes it with its commits, branches and tags, and creates an empty one. To keep them, leave the repository and its namespace as they are, and declare another repository with a new ID and name.";
      // For a requested replace, the reconciler adds how to allow it.
      return requested
        ? message
        : `${message} To replace the repository anyway, run \`notation plan\` with both --replace and --override-loss-protection for the repository.`;
    },
  })
  .requireDependencies<ArtifactsRepositoryDependencies>()
  .deriveParams(async ({ deps }) => ({
    AccountId: deps.namespace.outputRef("AccountId"),
    Namespace: deps.namespace.outputRef("Namespace"),
  }));

export type ArtifactsRepositoryInstance = InstanceType<
  typeof ArtifactsRepository
>;
