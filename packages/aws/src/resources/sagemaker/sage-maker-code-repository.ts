// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { change } from "src/resources/utils/calls";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { sageMakerClient } from "./client";
import {
  changesSettings,
  createNew,
  deleteNow,
  findLive,
  fixedParam,
  keptSetting,
  plainUrl,
  readTags,
  resourceName,
  tagsParam,
  text,
  writeTags,
} from "./shared";

const gitConfig = v.strictObject({
  RepositoryUrl: plainUrl,
  Branch: v.optional(text),
  SecretArn: v.optional(
    v.pipe(
      v.string(),
      v.regex(
        /^arn:aws[a-z-]*:secretsmanager:[a-z0-9-]*:\d{12}:secret:/,
        "Expected the ARN of a secret in AWS Secrets Manager",
      ),
    ),
  ),
});

export type SageMakerCodeRepositoryKey = { CodeRepositoryName: string };

export type SageMakerCodeRepositoryUpdateParams = {
  GitConfig: v.InferOutput<typeof gitConfig>;
  Tags?: Tags;
};

export type SageMakerCodeRepositoryCreateParams = SageMakerCodeRepositoryKey &
  SageMakerCodeRepositoryUpdateParams;

export type SageMakerCodeRepositorySchema = {
  Key: SageMakerCodeRepositoryKey;
  CreateParams: SageMakerCodeRepositoryCreateParams;
  UpdateParams: SageMakerCodeRepositoryUpdateParams;
  ReadResult: { CodeRepositoryArn?: string };
};

const KIND = "a code repository";

const sageMakerCodeRepository = resource<SageMakerCodeRepositorySchema>({
  type: "aws/sagemaker/SageMakerCodeRepository",
  provider: "@notation/aws/resources/sagemaker",
  deletes: false,
  requireCreateResult: true,
  untested: true,
}).defineSchema({
  CodeRepositoryName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: resourceName,
    rejectReplace: fixedParam(KIND, "CodeRepositoryName"),
  },
  /**
   * The URL and the default branch can't change. `SecretArn` is the secret in
   * AWS Secrets Manager with the credentials for the repository.
   */
  GitConfig: { propertyType: "param", presence: "required", value: gitConfig },
  Tags: tagsParam,
  CodeRepositoryArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * Untested. Replacement is disabled. A Git repository that notebook instances
 * can use. Create fails when a repository with the name exists.
 *
 * Follows the blueprint `aws/sagemaker/code-repository` at version 1.0.0.
 */
export const SageMakerCodeRepository = sageMakerCodeRepository.defineOperations(
  {
    create: async (params) => {
      await createNew(
        nameOf(params),
        () => find(params),
        () =>
          sageMakerClient().createCodeRepository({
            CodeRepositoryName: params.CodeRepositoryName,
            GitConfig: params.GitConfig,
            Tags: tagList(params.Tags, "Key", "Value"),
          }),
      );
    },

    read: async (key, _context, params) => {
      const live = await read(key);
      return {
        CodeRepositoryName: key.CodeRepositoryName,
        ...(params
          ? observedSettings(["GitConfig"], live as typeof params, params)
          : { GitConfig: live.GitConfig }),
        Tags: await readTags(live.CodeRepositoryArn),
        CodeRepositoryArn: live.CodeRepositoryArn,
      };
    },

    update: async (key, patch, params) => {
      if (changesSettings(patch)) {
        const live = await read(key);
        // The URL and the branch of the live repository can also differ.
        const fixed = fixedMember(live.GitConfig, params.GitConfig);
        if (fixed) throw new Error(fixed);
        await change(() =>
          sageMakerClient().updateCodeRepository({
            CodeRepositoryName: key.CodeRepositoryName,
            GitConfig: { SecretArn: params.GitConfig.SecretArn },
          }),
        );
      }
      if ("Tags" in patch) {
        await writeTags((await read(key)).CodeRepositoryArn, params.Tags);
      }
    },

    delete: (key) =>
      deleteNow(
        nameOf(key),
        () => find(key),
        () =>
          sageMakerClient().deleteCodeRepository({
            CodeRepositoryName: key.CodeRepositoryName,
          }),
      ),

    rejectChange: (previous, desired, { replace }) => {
      if (replace || !desired) return undefined;
      const fixed = fixedMember(previous.GitConfig, desired.GitConfig);
      if (fixed) return fixed;
      const removed = removedMember(
        previous.GitConfig,
        desired.GitConfig,
        "GitConfig",
      );
      return removed && keptSetting(removed);
    },
  },
);

export type SageMakerCodeRepositoryInstance = InstanceType<
  typeof SageMakerCodeRepository
>;

type GitConfig = SageMakerCodeRepositoryUpdateParams["GitConfig"];

const nameOf = (key: SageMakerCodeRepositoryKey) =>
  `the code repository ${key.CodeRepositoryName}`;

const find = ({ CodeRepositoryName }: SageMakerCodeRepositoryKey) => {
  const sageMaker = sageMakerClient();
  return findLive(
    () => sageMaker.describeCodeRepository({ CodeRepositoryName }),
    {
      name: CodeRepositoryName,
      page: async (NextToken) => {
        const output = await sageMaker.listCodeRepositories({
          NameContains: CodeRepositoryName,
          NextToken,
        });
        return {
          names: (output.CodeRepositorySummaryList ?? []).map(
            (entry) => entry.CodeRepositoryName,
          ),
          next: output.NextToken,
        };
      },
    },
  );
};

async function read(key: SageMakerCodeRepositoryKey) {
  const live = await find(key);
  if (!live) {
    throw new ResourceNotFoundError("SageMakerCodeRepository was not found");
  }
  return live;
}

/** Returns why deploy can't change the URL or the branch. */
function fixedMember(
  previous: Partial<GitConfig> | undefined,
  desired: GitConfig,
): string | undefined {
  if (!previous || isUnknownAfterApply(previous)) return undefined;
  if (isUnknownAfterApply(desired)) return undefined;
  for (const name of ["RepositoryUrl", "Branch"] as const) {
    const [before, after] = [previous[name], desired[name]];
    // Without a branch in config, SageMaker can report the one that it uses.
    if (after === undefined && name === "Branch") continue;
    if (isUnknownAfterApply(before) || isUnknownAfterApply(after)) continue;
    if (before !== after) return fixedParam(KIND, `GitConfig.${name}`)();
  }
  return undefined;
}
