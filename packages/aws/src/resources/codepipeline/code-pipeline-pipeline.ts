// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  GetPipelineOutput,
  UpdatePipelineInput,
} from "@notation/blueprints-aws-codepipeline";
import { codePipelineClient } from "src/resources/codepipeline/client";
import {
  artifactStore,
  executionModes,
  isPlainSetting,
  nameValue,
  pipelineTypes,
  roleArn,
  stages,
  triggers,
  variables,
} from "src/resources/codepipeline/pipeline-schema";
import { tagsValue } from "src/resources/tags";
import { onlyDeclared } from "src/resources/utils/declared-members";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { settingsToSend } from "src/resources/utils/settings";
import {
  allTags,
  replaceTags,
  tagList,
  tagsOfList,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";

const artifactStores = v.record(v.string(), artifactStore);

export type CodePipelinePipelineUpdateParams = {
  RoleArn: string;
  ArtifactStore?: v.InferOutput<typeof artifactStore>;
  ArtifactStores?: v.InferOutput<typeof artifactStores>;
  Stages: v.InferOutput<typeof stages>;
  ExecutionMode?: (typeof executionModes)[number];
  PipelineType?: (typeof pipelineTypes)[number];
  Variables?: v.InferOutput<typeof variables>;
  Triggers?: v.InferOutput<typeof triggers>;
  Tags?: Tags;
};

export type CodePipelinePipelineCreateParams =
  CodePipelinePipelineUpdateParams & { Name: string };

export type CodePipelinePipelineSchema = {
  Key: { Name: string };
  CreateParams: CodePipelinePipelineCreateParams;
  UpdateParams: CodePipelinePipelineUpdateParams;
  ReadResult: { PipelineArn?: string };
};

const codePipelinePipeline = resource<CodePipelinePipelineSchema>({
  type: "aws/codepipeline/CodePipelinePipeline",
  provider: "@notation/aws/resources/codepipeline",
  deletes: "running executions and the execution history",
  requireCreateResult: true,
  untested: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;
const required = { propertyType: "param", presence: "required" } as const;

const codePipelinePipelineSchema = codePipelinePipeline.defineSchema({
  Name: {
    ...required,
    primaryKey: true,
    immutable: true,
    value: nameValue,
  },
  PipelineArn: {
    propertyType: "computed",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** The role that CodePipeline uses. It must trust `codepipeline.amazonaws.com`. */
  RoleArn: { ...required, value: roleArn },
  /** The bucket for the artifacts. Set this or `ArtifactStores`. */
  ArtifactStore: { ...optional, value: artifactStore },
  /** A bucket for each region, for a pipeline with actions in other regions. */
  ArtifactStores: { ...optional, value: artifactStores },
  Stages: { ...required, value: stages },
  /** `QUEUED` and `PARALLEL` need the pipeline type `V2`. */
  ExecutionMode: {
    ...optional,
    value: v.picklist(executionModes),
    default: "SUPERSEDED",
  },
  /** The types have different prices. */
  PipelineType: { ...optional, value: v.picklist(pipelineTypes) },
  Variables: { ...optional, value: variables, default: [] },
  Triggers: { ...optional, value: triggers },
  Tags: { ...optional, value: tagsValue, default: {} },
} as const);

/**
 * Untested. Replacement is disabled. A pipeline of CodePipeline, which starts
 * to run as soon as it is created. Create fails when the name is taken, and
 * deploy doesn't take the pipeline over. An update writes the whole pipeline
 * and cancels its executions, except those in the mode `PARALLEL`.
 *
 * Follows the blueprint `aws/codepipeline/pipeline` at version 1.0.0.
 */
export const CodePipelinePipeline = codePipelinePipelineSchema.defineOperations(
  {
    create: async (params) => {
      try {
        await codePipelineClient().createPipeline({
          pipeline: definition(params.Name, params),
          tags: tagList(params.Tags, "key", "value"),
        });
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") {
          throw new Error(
            `A pipeline named ${params.Name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the pipeline. Check it in CodePipeline, and delete it only if it is yours.`,
            { cause: error },
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async ({ Name }, _context, params) => {
      const { pipeline, arn } = await describe(Name);
      return {
        Name,
        PipelineArn: arn,
        ...readSettings(pipeline, params),
        Tags: await readTags(tagTarget(arn, "pipelineArn")),
      };
    },

    update: async ({ Name }, patch, params) => {
      const { pipeline, arn } = await describe(Name);
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        // UpdatePipeline removes what the request leaves out. Config doesn't
        // say what these two should be, so they stay as they are.
        const kept = {
          ...(!("PipelineType" in patch) && {
            pipelineType: pipeline.pipelineType,
          }),
          ...(!("Triggers" in patch) && { triggers: pipeline.triggers }),
        };
        // Plan doesn't show what someone else has added to a store, such as a
        // key for its encryption.
        const stores = settingsToSend<Params>(
          (["ArtifactStore", "ArtifactStores"] as const).filter(
            (name) => params[name],
          ),
          {
            ...params,
            ArtifactStore: pipeline.artifactStore,
            ArtifactStores: pipeline.artifactStores,
          } as Params,
          patch,
          params,
        );
        try {
          await codePipelineClient().updatePipeline({
            pipeline: {
              ...kept,
              ...definition(Name, { ...params, ...stores }),
            },
          });
        } catch (error) {
          throw mapToStandardError(error);
        }
      }
      if ("Tags" in patch) {
        const resourceArn = tagTarget(arn, "pipelineArn");
        const codePipeline = codePipelineClient();
        try {
          await replaceTags(await readTags(resourceArn), params.Tags ?? {}, {
            untag: (tagKeys) =>
              codePipeline.untagResource({ resourceArn, tagKeys }),
            tag: (tags) =>
              codePipeline.tagResource({
                resourceArn,
                tags: tagList(tags, "key", "value") ?? [],
              }),
          });
        } catch (error) {
          throw mapToStandardError(error);
        }
      }
    },

    delete: async ({ Name }) => {
      try {
        await codePipelineClient().deletePipeline({ name: Name });
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (previous, desired) =>
      desired &&
      previous.PipelineType !== undefined &&
      desired.PipelineType === undefined
        ? "AWS has no documented way to reset PipelineType. Set it to the value that you want instead of removing it."
        : undefined,
  },
);

export type CodePipelinePipelineInstance = InstanceType<
  typeof CodePipelinePipeline
>;

type Params = CodePipelinePipelineUpdateParams;
type Pipeline = NonNullable<GetPipelineOutput["pipeline"]>;

async function describe(name: string) {
  let output;
  try {
    output = await codePipelineClient().getPipeline({ name });
  } catch (error) {
    const known = matchError(error);
    if (known?.kind !== "not found") throw mapToStandardError(error, { known });
    throw new ResourceNotFoundError("The pipeline was not found", {
      cause: error,
    });
  }
  const { pipeline, metadata } = output;
  if (!pipeline) throw new ResourceNotFoundError("The pipeline was not found");
  return { pipeline, arn: metadata?.pipelineArn };
}

/** The whole pipeline. A member that config leaves out isn't set. */
const definition = (
  name: string,
  params: Params,
): UpdatePipelineInput["pipeline"] => ({
  name,
  roleArn: params.RoleArn,
  stages: params.Stages,
  executionMode: params.ExecutionMode ?? "SUPERSEDED",
  ...(params.ArtifactStore && { artifactStore: params.ArtifactStore }),
  ...(params.ArtifactStores && { artifactStores: params.ArtifactStores }),
  ...(params.PipelineType && { pipelineType: params.PipelineType }),
  ...(params.Variables && { variables: params.Variables }),
  ...(params.Triggers && { triggers: params.Triggers }),
});

/**
 * The settings as config would declare them. The blueprint doesn't list what
 * CodePipeline fills in, and an update for such a difference would cancel the
 * executions each time. So only the members that config sets are compared.
 */
function readSettings(
  pipeline: Pipeline,
  params: Partial<Params> | undefined,
): Partial<Params> {
  return {
    RoleArn: pipeline.roleArn,
    ArtifactStore: onlyDeclared(pipeline.artifactStore, params?.ArtifactStore),
    ArtifactStores: onlyDeclared(
      pipeline.artifactStores,
      params?.ArtifactStores,
    ),
    Stages: onlyDeclared(withoutSecrets(pipeline.stages), params?.Stages ?? []),
    ExecutionMode: pipeline.executionMode ?? "SUPERSEDED",
    PipelineType: params?.PipelineType && pipeline.pipelineType,
    Variables: (pipeline.variables ?? []).map(
      ({ name, description, defaultValue }) => ({
        name,
        ...(description && { description }),
        ...(defaultValue !== undefined && { defaultValue: "[hidden]" }),
      }),
    ),
    Triggers: onlyDeclared(pipeline.triggers, params?.Triggers),
  } as Partial<Params>;
}

/**
 * Hides each value that can hold a secret, because state and the step log keep
 * a read. Someone can have added one outside Notation.
 */
function withoutSecrets<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutSecrets) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, entry]) => {
      if (name === "configuration" && entry) {
        return [
          name,
          Object.fromEntries(
            Object.entries(entry).map(([setting, text]) => [
              setting,
              isPlainSetting(setting, entry as Record<string, unknown>)
                ? text
                : "[hidden]",
            ]),
          ),
        ];
      }
      if (name === "environmentVariables" && Array.isArray(entry)) {
        return [
          name,
          entry.map((variable) =>
            variable.type === "SECRETS_MANAGER"
              ? variable
              : { ...variable, type: "PLAINTEXT", value: "[hidden]" },
          ),
        ];
      }
      return [name, withoutSecrets(entry)];
    }),
  ) as T;
}

async function readTags(resourceArn: string): Promise<Tags> {
  try {
    return await allTags(async (nextToken) => {
      const page = await codePipelineClient().listTagsForResource({
        resourceArn,
        nextToken,
      });
      return {
        tags: tagsOfList(page.tags, "key", "value"),
        next: page.nextToken,
      };
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}
