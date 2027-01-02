// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeRepositoriesOutput } from "@notation/blueprints-aws-ecr";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { tagsValue } from "src/resources/tags";
import { replaceTags, tagList, tagsOfList } from "src/resources/utils/tags";
import { ecrClient } from "./client";

const values = (
  await optionalPackage(
    "ecr",
    () => import("@notation/blueprints-aws-ecr/repository"),
  )
).values;

const exclusionFilters = v.pipe(
  v.array(
    v.strictObject({
      filterType: v.picklist(
        values["imageTagMutabilityExclusionFilters[].filterType"],
      ),
      /** A tag, in which `*` stands for any characters. */
      filter: v.pipe(
        v.string(),
        v.regex(
          /^[0-9a-zA-Z._*-]{1,128}$/,
          "Expected 1 to 128 letters, digits and . _ * -",
        ),
      ),
    }),
  ),
  v.maxLength(5, "Expected at most 5 filters"),
);

const scanning = v.strictObject({ scanOnPush: v.boolean() });

const encryption = v.variant("encryptionType", [
  v.strictObject({ encryptionType: v.literal("AES256") }),
  v.strictObject({
    encryptionType: v.picklist(["KMS", "KMS_DSSE"]),
    /**
     * An alias, key ID or key ARN, in the region of the repository. Without
     * it, ECR uses the key that AWS manages.
     */
    kmsKey: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(2_048))),
  }),
]);

type RepositorySettings = {
  ImageTagMutability?: (typeof values)["imageTagMutability"][number];
  ImageTagMutabilityExclusionFilters?: v.InferOutput<typeof exclusionFilters>;
  ImageScanningConfiguration?: v.InferOutput<typeof scanning>;
  Tags?: Record<string, string>;
};

export type ECRRepositorySchema = {
  Key: { RepositoryName: string };
  CreateParams: {
    RepositoryName: string;
    EncryptionConfiguration?: v.InferOutput<typeof encryption>;
  } & RepositorySettings;
  UpdateParams: RepositorySettings;
  ReadResult: {
    RepositoryArn: string;
    RepositoryUri: string;
  } & RepositorySettings;
};

const ecrRepository = resource<ECRRepositorySchema>({
  type: "aws/ecr/ECRRepository",
  provider: "@notation/aws/resources/ecr",
  // ECR refuses to delete a repository that has images.
  deletes: "policies",
  requireCreateResult: true,
});

const ecrRepositorySchema = ecrRepository.defineSchema({
  RepositoryName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    rejectReplace: (previous, desired) =>
      `The repository name is ${desired}, but this ECR repository was created as ${previous}. ECR can't rename a repository. Set the name back to ${previous} to keep it. To move to a new name, declare another repository with its own ID.`,
    value: v.pipe(
      v.string(),
      v.minLength(2),
      v.maxLength(256),
      v.regex(
        /^[a-z0-9]+((\.|_|__|-+)[a-z0-9]+)*(\/[a-z0-9]+((\.|_|__|-+)[a-z0-9]+)*)*$/,
        "Expected lowercase letters and digits, with . _ __ - or / between them",
      ),
    ),
  },
  RepositoryArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The address that images are pushed to and pulled from, without a tag. */
  RepositoryUri: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** Whether a push can move a tag to another image. */
  ImageTagMutability: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.imageTagMutability),
    default: "MUTABLE",
  },
  /**
   * The tags that are the exception to `IMMUTABLE_WITH_EXCLUSION` or
   * `MUTABLE_WITH_EXCLUSION`.
   */
  ImageTagMutabilityExclusionFilters: {
    propertyType: "param",
    presence: "optional",
    value: exclusionFilters,
    default: [],
  },
  /**
   * Whether ECR scans each image after a push. AWS is replacing this setting
   * with one for the whole registry. So this has no default, and deploy leaves
   * the setting alone unless config sets it.
   */
  ImageScanningConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: scanning,
  },
  /** How ECR encrypts the images. ECR can't change it later. */
  EncryptionConfiguration: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: encryption,
    default: { encryptionType: "AES256" },
    rejectReplace: () =>
      "ECR can't change the encryption of a repository. Set EncryptionConfiguration back to keep this one. To change the encryption, declare another repository with its own ID and name, and push the images to it.",
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
} as const);

/**
 * A private ECR repository. Create fails when a repository has the name, and
 * deploy doesn't take it over. ECR deletes only a repository without images.
 *
 * Follows the blueprint `aws/ecr/repository` at version 1.0.0.
 */
export const ECRRepository = ecrRepositorySchema.defineOperations({
  create: async (params) => {
    const ecr = ecrClient();
    try {
      await ecr.createRepository({
        repositoryName: params.RepositoryName,
        ...tagMutability(params),
        imageScanningConfiguration: params.ImageScanningConfiguration,
        encryptionConfiguration: params.EncryptionConfiguration,
        tags: tagList(params.Tags, "Key", "Value"),
      });
    } catch (error) {
      const known = matchError(error, ecr.createRepository);
      // A plain error, because deploy takes over a resource that is reported
      // as existing.
      if (known?.kind === "already exists") {
        throw new Error(
          `An ECR repository named ${params.RepositoryName} already exists, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, choose another name. If an earlier deploy was interrupted, it may have made the repository. Delete it and deploy again only if it is yours and you don't need its images.`,
          { cause: error },
        );
      }
      throw mapToStandardCreateError(error, { known });
    }
  },

  // EncryptionConfiguration is left out. ECR can't change it, so it can't
  // drift.
  read: async (key) => {
    const found = await describe(key.RepositoryName);
    return {
      RepositoryName: key.RepositoryName,
      RepositoryArn: found.repositoryArn,
      RepositoryUri: found.repositoryUri,
      ImageTagMutability: found.imageTagMutability ?? "MUTABLE",
      ImageTagMutabilityExclusionFilters:
        found.imageTagMutabilityExclusionFilters ?? [],
      ImageScanningConfiguration: {
        scanOnPush: found.imageScanningConfiguration?.scanOnPush ?? false,
      },
      Tags: await getTags(found.repositoryArn),
    };
  },

  update: async (key, patch, params) => {
    const ecr = ecrClient();
    const repositoryName = key.RepositoryName;
    try {
      if (
        "ImageTagMutability" in patch ||
        "ImageTagMutabilityExclusionFilters" in patch
      ) {
        await ecr.putImageTagMutability({
          repositoryName,
          ...tagMutability(params),
        });
      }
      if ("ImageScanningConfiguration" in patch) {
        await ecr.putImageScanningConfiguration({
          repositoryName,
          imageScanningConfiguration: params.ImageScanningConfiguration ?? {
            scanOnPush: false,
          },
        });
      }
    } catch (error) {
      throw mapToStandardError(error);
    }
    if ("Tags" in patch) {
      const { repositoryArn: resourceArn } = await describe(repositoryName);
      const current = await getTags(resourceArn);
      try {
        await replaceTags(current, params.Tags ?? {}, {
          untag: (tagKeys) => ecr.untagResource({ resourceArn, tagKeys }),
          tag: (tags) =>
            ecr.tagResource({
              resourceArn,
              tags: tagList(tags, "Key", "Value")!,
            }),
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    }
  },

  // Never sends `force`, which deletes the images too.
  delete: async (key) => {
    const ecr = ecrClient();
    try {
      await ecr.deleteRepository({ repositoryName: key.RepositoryName });
    } catch (error) {
      const known = matchError(error, ecr.deleteRepository);
      if (known?.kind === "not found") return;
      if (known?.code === "RepositoryNotEmptyException") {
        throw new ResourceDeletionRefusedError(
          `The ECR repository ${key.RepositoryName} still has images. ECR deletes only an empty repository, and Notation never deletes images. Delete them yourself if you don't need them, then try again.`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
  },

  rejectChange: (_previous, _desired, context) =>
    context.requested
      ? "Replacing this ECR repository deletes it and its policies, and creates it again. ECR deletes only an empty repository, so the replace fails while the repository has images."
      : undefined,
});

export type ECRRepositoryInstance = InstanceType<typeof ECRRepository>;

/** ECR refuses an empty list of filters. */
function tagMutability(params: RepositorySettings) {
  const filters = params.ImageTagMutabilityExclusionFilters ?? [];
  return {
    imageTagMutability: params.ImageTagMutability ?? "MUTABLE",
    imageTagMutabilityExclusionFilters:
      filters.length > 0 ? filters : undefined,
  };
}

const notFound = (cause?: unknown) =>
  new ResourceNotFoundError("ECR repository was not found", { cause });

async function describe(
  name: string,
): Promise<NonNullable<DescribeRepositoriesOutput["repositories"]>[number]> {
  const ecr = ecrClient();
  try {
    const { repositories } = await ecr.describeRepositories({
      repositoryNames: [name],
    });
    const found = repositories?.find((entry) => entry.repositoryName === name);
    if (!found) throw notFound();
    return found;
  } catch (error) {
    const known = matchError(error, ecr.describeRepositories);
    if (known?.kind === "not found") throw notFound(error);
    throw mapToStandardError(error, { known });
  }
}

async function getTags(resourceArn: string): Promise<Record<string, string>> {
  const ecr = ecrClient();
  try {
    const { tags } = await ecr.listTagsForResource({ resourceArn });
    return tagsOfList(tags, "Key", "Value");
  } catch (error) {
    const known = matchError(error, ecr.listTagsForResource);
    if (known?.kind === "not found") throw notFound(error);
    throw mapToStandardError(error, { known });
  }
}
