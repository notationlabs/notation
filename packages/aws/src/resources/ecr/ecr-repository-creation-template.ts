// Checking level: untested
import { isDeepStrictEqual } from "node:util";
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  DescribeRepositoryCreationTemplatesOutput,
  UpdateRepositoryCreationTemplateInput,
} from "@notation/blueprints-aws-ecr";
import { samePolicy } from "src/resources/s3-policy-document";
import { tagsValue } from "src/resources/tags";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
  removedParam,
} from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { isSet } from "src/resources/utils/is-set";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import { tagList, tagsOfList, type Tags } from "src/resources/utils/tags";
import { ecrClient } from "./client";
import {
  ECRLifecyclePolicy,
  type ECRLifecyclePolicyDocument,
} from "./ecr-lifecycle-policy";
import {
  ECRRepositoryPolicy,
  type ECRRepositoryPolicyDocument,
} from "./ecr-repository-policy";

const values = (
  await optionalPackage(
    "ecr",
    () => import("@notation/blueprints-aws-ecr/repository-creation-template"),
  )
).values;

export type ECRRepositoryCreationTemplateKey = { Prefix: string };

export type ECRRepositoryCreationTemplateUpdateParams = {
  AppliedFor: (typeof values)["appliedFor"][number][];
  Description?: string;
  EncryptionConfiguration?: {
    encryptionType: (typeof values)["encryptionConfiguration.encryptionType"][number];
    kmsKey?: string;
  };
  ResourceTags?: Tags;
  ImageTagMutability?: (typeof values)["imageTagMutability"][number];
  ImageTagMutabilityExclusionFilters?: {
    filterType: "WILDCARD";
    filter: string;
  }[];
  RepositoryPolicy?: ECRRepositoryPolicyDocument;
  LifecyclePolicy?: ECRLifecyclePolicyDocument;
  CustomRoleArn?: string;
};

export type ECRRepositoryCreationTemplateSchema = {
  Key: ECRRepositoryCreationTemplateKey;
  CreateParams: ECRRepositoryCreationTemplateKey &
    ECRRepositoryCreationTemplateUpdateParams;
  UpdateParams: ECRRepositoryCreationTemplateUpdateParams;
  ReadResult: {};
};

const ecrRepositoryCreationTemplate =
  resource<ECRRepositoryCreationTemplateSchema>({
    type: "aws/ecr/ECRRepositoryCreationTemplate",
    provider: "@notation/aws/resources/ecr",
    deletes: false,
    untested: true,
    requireCreateResult: true,
    // The blueprint doesn't say how soon a list has a new template.
    readLagsCreate: true,
  });

const arn = (what: string) =>
  v.pipe(
    v.string(),
    v.maxLength(2_048),
    v.startsWith("arn:", `Expected the ARN of ${what}`),
  );

const ecrRepositoryCreationTemplateSchema =
  ecrRepositoryCreationTemplate.defineSchema({
    /**
     * The start of the names of the repositories, such as `shop`, without a `/`
     * at its end. `ROOT` is for those that no other template applies to.
     */
    Prefix: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.pipe(
        v.string(),
        v.maxLength(256),
        v.regex(
          /^([a-z0-9]+((\.|_|__|-+)[a-z0-9]+)*(\/[a-z0-9]+((\.|_|__|-+)[a-z0-9]+)*)*|ROOT)$/,
          "Expected ROOT, or lowercase letters and digits, with . _ __ - or / between them",
        ),
      ),
      rejectReplace: () =>
        "ECR can't change the prefix of a template. Set it back, and declare another template with its own ID for the new prefix.",
    },
    /** When ECR uses the template to create a repository. */
    AppliedFor: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.array(v.picklist(values["appliedFor"])),
        v.minLength(1),
        v.check(
          (entries) => new Set(entries).size === entries.length,
          "Expected each value once",
        ),
      ),
    },
    Description: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
    },
    /** How ECR encrypts the repositories. KMS needs a `CustomRoleArn`. */
    EncryptionConfiguration: {
      propertyType: "param",
      presence: "optional",
      value: v.variant("encryptionType", [
        v.strictObject({ encryptionType: v.literal("AES256") }),
        v.strictObject({
          encryptionType: v.picklist(["KMS", "KMS_DSSE"]),
          /** The whole ARN of a key in the region. */
          kmsKey: v.optional(
            v.pipe(
              v.string(),
              v.maxLength(2_048),
              v.regex(
                /^arn:aws[a-z0-9-]*:kms:[a-z0-9-]+:[0-9]{12}:key\/[a-z0-9-]+$/,
                "Expected the ARN of a KMS key, not an alias or a key ID",
              ),
            ),
          ),
        }),
      ]),
    },
    /** The tags of the repositories. They need a `CustomRoleArn`. */
    ResourceTags: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(tagsValue, v.minEntries(1, "Expected at least one tag")),
    },
    /** Whether a push can move a tag to another image. */
    ImageTagMutability: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(values.imageTagMutability),
    },
    /** The tags that are the exception to a value with `_WITH_EXCLUSION`. */
    ImageTagMutabilityExclusionFilters: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.array(
          v.strictObject({
            filterType: v.literal("WILDCARD"),
            filter: v.pipe(
              v.string(),
              v.regex(
                /^[0-9a-zA-Z._*-]{1,128}$/,
                "Expected 1 to 128 letters, digits and . _ * -",
              ),
            ),
          }),
        ),
        v.minLength(1),
        v.maxLength(5, "Expected at most 5 filters"),
      ),
    },
    /** Who can push and pull the images, as in `ECRRepositoryPolicy`. */
    RepositoryPolicy: {
      propertyType: "param",
      presence: "optional",
      value: ECRRepositoryPolicy.schema.Policy.value,
    },
    /** Which images ECR deletes, as in `ECRLifecyclePolicy`. */
    LifecyclePolicy: {
      propertyType: "param",
      presence: "optional",
      value: ECRLifecyclePolicy.schema.Policy.value,
    },
    /** The role that ECR uses to create the repositories. */
    CustomRoleArn: {
      propertyType: "param",
      presence: "optional",
      value: arn("an IAM role"),
    },
  } as const);

type Settings = ECRRepositoryCreationTemplateUpdateParams;

const SETTINGS = [
  "AppliedFor",
  "Description",
  "EncryptionConfiguration",
  "ResourceTags",
  "ImageTagMutability",
  "ImageTagMutabilityExclusionFilters",
  "RepositoryPolicy",
  "LifecyclePolicy",
  "CustomRoleArn",
] as const;

/**
 * Untested. Replacement is disabled. The settings of the repositories that ECR
 * creates itself, for a pull-through cache, a replication or a push. A change
 * applies only to repositories that ECR creates later. Create fails when the
 * prefix has a template, and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/ecr/repository-creation-template` at version
 * 1.0.0.
 */
export const ECRRepositoryCreationTemplate =
  ecrRepositoryCreationTemplateSchema.defineOperations({
    create: async (params) => {
      if (await orMissing(findTemplate(params.Prefix))) {
        throw takenError(params.Prefix);
      }
      const ecr = ecrClient();
      try {
        await ecr.createRepositoryCreationTemplate({
          ...request(params),
          prefix: params.Prefix,
          appliedFor: params.AppliedFor,
        });
      } catch (error) {
        const known = matchError(error, ecr.createRepositoryCreationTemplate);
        // A plain error, because deploy takes over a resource that is reported
        // as existing.
        if (known?.kind === "already exists") {
          throw takenError(params.Prefix, error);
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async ({ Prefix }, _context, params) => {
      const live = settingsOf(await findTemplate(Prefix));
      if (!params) return { Prefix, ...live };
      return {
        Prefix,
        ...observedSettings(SETTINGS, live, params),
        ...observedDocuments(live, params),
      };
    },

    // It isn't documented what happens to a setting that the request leaves
    // out, so this also sends what someone else has set.
    update: async ({ Prefix }, patch, params) => {
      const live = settingsOf(await findTemplate(Prefix));
      await change(() =>
        ecrClient().updateRepositoryCreationTemplate({
          ...request(settingsToSend<Settings>(SETTINGS, live, patch, params)),
          prefix: Prefix,
        }),
      );
    },

    delete: ({ Prefix }) =>
      remove(() =>
        ecrClient().deleteRepositoryCreationTemplate({ prefix: Prefix }),
      ),

    rejectChange: (previous, desired, { replace }) => {
      if (replace || !desired) return undefined;
      const removed =
        removedParam(previous, desired, SETTINGS) ??
        removedKey(
          previous.EncryptionConfiguration,
          desired.EncryptionConfiguration,
        );
      return removed
        ? `AWS doesn't document how to remove ${removed} from a template. Set it to the value that you want instead. To go back to ECR's default, remove this resource and deploy, then declare it again. Repositories that ECR creates in between don't get the settings of the template.`
        : undefined;
    },

    deriveParams: ({ config }) => {
      checkRole(config);
      return {};
    },
  });

export type ECRRepositoryCreationTemplateInstance = InstanceType<
  typeof ECRRepositoryCreationTemplate
>;

type Template = NonNullable<
  DescribeRepositoryCreationTemplatesOutput["repositoryCreationTemplates"]
>[number];

const takenError = (prefix: string, cause?: unknown) =>
  new Error(
    `The ECR registry already has a repository creation template for ${prefix}, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. If an earlier deploy was interrupted and made this template, delete it and deploy again.`,
    { cause },
  );

/** Throws the error for a missing resource without the template. */
async function findTemplate(prefix: string): Promise<Template> {
  const name = "ECRRepositoryCreationTemplate";
  // The blueprint doesn't say how ECR answers for a prefix without a template,
  // so this lists them all.
  const live = await readOrMissing(name, () =>
    findEntry(
      async (nextToken) => {
        const page = await ecrClient().describeRepositoryCreationTemplates({
          nextToken,
        });
        return {
          entries: page.repositoryCreationTemplates,
          next: page.nextToken,
        };
      },
      (entry) => [entry.prefix],
      [prefix],
    ),
  );
  if (!live) throw new ResourceNotFoundError(`${name} was not found`);
  return live;
}

function settingsOf(live: Template): Settings {
  const tags = tagsOfList(live.resourceTags, "Key", "Value");
  const policy = live.repositoryPolicy
    ? JSON.parse(live.repositoryPolicy)
    : undefined;
  return {
    AppliedFor: live.appliedFor,
    Description: live.description || undefined,
    EncryptionConfiguration: live.encryptionConfiguration,
    ResourceTags: Object.keys(tags).length > 0 ? tags : undefined,
    ImageTagMutability: live.imageTagMutability,
    ImageTagMutabilityExclusionFilters: live.imageTagMutabilityExclusionFilters
      ?.length
      ? live.imageTagMutabilityExclusionFilters
      : undefined,
    RepositoryPolicy: policy && {
      ...policy,
      Statement: [policy.Statement ?? []].flat(),
    },
    LifecyclePolicy: live.lifecyclePolicy
      ? JSON.parse(live.lifecyclePolicy)
      : undefined,
    CustomRoleArn: live.customRoleArn || undefined,
  };
}

/**
 * Returns the tags and policies that config sets. Unlike `observedSettings`,
 * this keeps what someone added to them, such as a condition of a statement.
 */
function observedDocuments(
  live: Settings,
  params: Partial<Settings>,
): Partial<Settings> {
  const repository = params.RepositoryPolicy;
  const lifecycle = params.LifecyclePolicy;
  return {
    ...(params.ResourceTags && { ResourceTags: live.ResourceTags ?? {} }),
    ...(repository && {
      RepositoryPolicy:
        live.RepositoryPolicy && samePolicy(live.RepositoryPolicy, repository)
          ? repository
          : (live.RepositoryPolicy ?? { Version: "2012-10-17", Statement: [] }),
    }),
    ...(lifecycle && {
      LifecyclePolicy:
        live.LifecyclePolicy &&
        isDeepStrictEqual(
          byPriority(live.LifecyclePolicy),
          byPriority(lifecycle),
        )
          ? lifecycle
          : (live.LifecyclePolicy ?? { rules: [] }),
    }),
  };
}

/** ECR applies the rules by priority, whatever their order in the list is. */
const byPriority = ({ rules }: ECRLifecyclePolicyDocument) =>
  [...rules].sort((a, b) => a.rulePriority - b.rulePriority);

const request = (
  settings: Partial<Settings>,
): Omit<UpdateRepositoryCreationTemplateInput, "prefix"> => ({
  appliedFor: settings.AppliedFor,
  description: settings.Description,
  encryptionConfiguration: settings.EncryptionConfiguration,
  resourceTags: tagList(settings.ResourceTags, "Key", "Value"),
  imageTagMutability: settings.ImageTagMutability,
  imageTagMutabilityExclusionFilters:
    settings.ImageTagMutabilityExclusionFilters,
  repositoryPolicy:
    settings.RepositoryPolicy && JSON.stringify(settings.RepositoryPolicy),
  lifecyclePolicy:
    settings.LifecyclePolicy && JSON.stringify(settings.LifecyclePolicy),
  customRoleArn: settings.CustomRoleArn,
});

type Encryption = Settings["EncryptionConfiguration"];

/** Whether config leaves out the KMS key, but still wants KMS. */
const removedKey = (previous: Encryption, desired: Encryption) =>
  previous?.kmsKey !== undefined &&
  desired !== undefined &&
  !isUnknownAfterApply(desired) &&
  desired.encryptionType !== "AES256" &&
  desired.kmsKey === undefined
    ? "EncryptionConfiguration.kmsKey"
    : undefined;

/** ECR needs a role to create repositories with tags or a KMS key. */
function checkRole(config: Partial<Settings>): void {
  if (isSet(config, "CustomRoleArn")) return;
  const encrypted =
    isSet(config, "EncryptionConfiguration") &&
    config.EncryptionConfiguration?.encryptionType !== "AES256";
  const needs = isSet(config, "ResourceTags")
    ? "ResourceTags"
    : encrypted
      ? "KMS encryption"
      : undefined;
  if (needs) {
    throw new Error(
      `${needs} of a repository creation template needs a CustomRoleArn, the role that ECR uses to create the repositories.`,
    );
  }
}
