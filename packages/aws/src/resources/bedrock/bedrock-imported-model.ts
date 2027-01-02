// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  GetImportedModelOutput,
  GetModelImportJobOutput,
} from "@notation/blueprints-aws-bedrock";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { bedrockClient } from "./client";
import {
  allPages,
  deleteAndWait,
  messageOf,
  readOrMissing,
  readTags,
  refuseTakenName,
  writeTags,
  type Context,
} from "./shared";

export type BedrockImportedModelKey = {
  ImportedModelName: string;
  JobArn: string;
};

export type BedrockImportedModelUpdateParams = { Tags?: Tags };

export type BedrockImportedModelCreateParams =
  BedrockImportedModelUpdateParams & {
    ImportedModelName: string;
    RoleArn: string;
    ModelDataSource: { s3DataSource: { s3Uri: string } };
    ImportedModelKmsKeyId?: string;
    VpcConfig?: { subnetIds: string[]; securityGroupIds: string[] };
  };

export type BedrockImportedModelSchema = {
  Key: BedrockImportedModelKey;
  CreateParams: BedrockImportedModelCreateParams;
  UpdateParams: BedrockImportedModelUpdateParams;
  ReadResult: { ModelArn: string };
};

const bedrockImportedModel = resource<BedrockImportedModelSchema>({
  type: "aws/bedrock/BedrockImportedModel",
  provider: "@notation/aws/resources/bedrock",
  deletes: "imported model",
  untested: true,
});

const fixedParam = (name: string) => () =>
  `Bedrock uses ${name} only for the import, and another import would delete this model. Set ${name} back, or declare another model with its own ID and name, move your app to it, and then remove this one.`;

const text = (maxLength: number) =>
  v.pipe(v.string(), v.minLength(1), v.maxLength(maxLength));

const bedrockImportedModelSchema = bedrockImportedModel.defineSchema({
  /** The import job that made the model, which shows whose model it is. */
  JobArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  ImportedModelName: {
    propertyType: "param",
    presence: "required",
    secondaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.maxLength(63),
      v.regex(
        /^([0-9a-zA-Z][_-]?)+$/,
        "Expected letters and digits, with single - and _ between them",
      ),
    ),
    rejectReplace: fixedParam("ImportedModelName"),
  },
  /** The ARN of the IAM role with which Bedrock reads the files. */
  RoleArn: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: text(2_048),
    rejectReplace: fixedParam("RoleArn"),
  },
  /** The folder in S3 that has the files of the model. */
  ModelDataSource: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.strictObject({
      s3DataSource: v.strictObject({
        s3Uri: v.pipe(
          text(1_024),
          v.startsWith("s3://", "Expected a URI that starts with s3://"),
        ),
      }),
    }),
    rejectReplace: fixedParam("ModelDataSource"),
  },
  /** The KMS key that encrypts the model. */
  ImportedModelKmsKeyId: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: text(2_048),
    rejectReplace: fixedParam("ImportedModelKmsKeyId"),
  },
  /** The VPC from which the job reads the files. */
  VpcConfig: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.strictObject({
      subnetIds: v.pipe(v.array(text(32)), v.minLength(1), v.maxLength(16)),
      securityGroupIds: v.pipe(
        v.array(text(32)),
        v.minLength(1),
        v.maxLength(5),
      ),
    }),
    rejectReplace: fixedParam("VpcConfig"),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
    default: {},
  },
  /** The model ID that your app uses. */
  ModelArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

/**
 * Untested. Replacement is disabled. A model whose files Bedrock imports from
 * S3. Deploy starts an import job, and waits for it. Create fails when the name
 * is taken.
 *
 * Follows the blueprints `aws/bedrock/imported-model` and
 * `aws/bedrock/model-import-job` at version 1.0.0.
 */
export const BedrockImportedModel = bedrockImportedModelSchema.defineOperations(
  {
    create: async (params) => {
      const bedrock = bedrockClient();
      const name = params.ImportedModelName;
      const models = await allPages(async (nextToken) => {
        const page = await bedrock.listImportedModels({
          nameContains: name,
          nextToken,
        });
        return { entries: page.modelSummaries, nextToken: page.nextToken };
      });
      refuseTakenName(
        "imported model",
        name,
        models.map(({ modelName }) => modelName),
      );
      const running = await runningJobs();
      const same = running.find((job) => job.importedModelName === name);
      if (same) {
        throw new Error(
          `The import job ${same.jobName} is already importing a model named ${name}. Choose another name. If an interrupted deploy started the job, wait until it ends, delete the model in Bedrock and deploy again.`,
        );
      }
      let jobArn: string | undefined;
      try {
        const output = await bedrock.createModelImportJob({
          jobName: newJobName(name),
          importedModelName: name,
          roleArn: params.RoleArn,
          modelDataSource: params.ModelDataSource,
          importedModelKmsKeyId: params.ImportedModelKmsKeyId,
          vpcConfig: params.VpcConfig,
          importedModelTags: tagList(params.Tags, "key", "value"),
        });
        jobArn = output.jobArn;
      } catch (error) {
        const known = matchError(error, bedrock.createModelImportJob);
        // An account can run one import job at a time.
        if (known?.kind === "quota" && (await runningJobs()).length > 0) {
          throw new ResourceOperationPendingError(
            `Waiting for another import job to end: ${messageOf(error)}`,
            { retryAfterMs: 60_000, cause: error },
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
      if (!jobArn) {
        throw new ResourceCreationUnknownError(
          `Bedrock returned no ARN for the job that imports ${name}`,
        );
      }
      return { JobArn: jobArn };
    },

    // The params that can't change are left out.
    read: async (key, context) => {
      const model = await readModel(key, context);
      return {
        ImportedModelName: key.ImportedModelName,
        JobArn: key.JobArn,
        ModelArn: model.modelArn,
        Tags: await readTags(model.modelArn),
      };
    },

    update: async (key, patch, params, _state, context) =>
      keepContext(context, async () => {
        if (!("Tags" in patch)) return;
        const { modelArn } = await readModel(key, context);
        await writeTags(modelArn, params.Tags);
      }),

    delete: async (key, _state, context) =>
      deleteAndWait(`the imported model ${key.ImportedModelName}`, context, {
        read: async () => {
          const { job, model } = await findImport(key);
          if (model || job?.status === "InProgress") return { model };
          // Bedrock keeps the job of a deleted model. The model is only late if
          // this delete saw the import run.
          const sawImport = context?.waits !== undefined && !context.deleted;
          if (sawImport) waitForNewModel(key, job, context);
          return undefined;
        },
        busy: ({ model }) =>
          model
            ? undefined
            : `the import of ${key.ImportedModelName}, because Bedrock can't stop it. Then deploy deletes the model`,
        remove: async ({ model }) =>
          bedrockClient().deleteImportedModel({
            modelIdentifier: model!.modelArn,
          }),
      }),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this BedrockImportedModel would delete the imported model."
        : undefined,
  },
);

export type BedrockImportedModelInstance = InstanceType<
  typeof BedrockImportedModel
>;

/** How often a finished job can have a model that no read finds yet. */
const MISSING_READS = 3;

/**
 * Returns a new name for an import job. Bedrock keeps the jobs, so an import
 * that failed has used its name. A job name can't contain `_`.
 */
const newJobName = (modelName: string) =>
  `${modelName.replaceAll("_", "-").slice(0, 50)}-${Date.now().toString(36)}`;

const runningJobs = () =>
  allPages(async (nextToken) => {
    const page = await bedrockClient().listModelImportJobs({
      statusEquals: "InProgress",
      nextToken,
    });
    return {
      entries: page.modelImportJobSummaries,
      nextToken: page.nextToken,
    };
  });

/**
 * Finds the job and its model. AWS doesn't say how long it keeps a job, so the
 * name also finds the model. The model counts only if the job made it.
 */
async function findImport(key: BedrockImportedModelKey): Promise<{
  job?: GetModelImportJobOutput;
  model?: GetImportedModelOutput;
}> {
  const bedrock = bedrockClient();
  const job = await readOrMissing(() =>
    bedrock.getModelImportJob({ jobIdentifier: key.JobArn }),
  );
  if (job && job.status !== "Completed") return { job };
  const model = await readOrMissing(() =>
    bedrock.getImportedModel({
      modelIdentifier: job?.importedModelArn || key.ImportedModelName,
    }),
  );
  return { job, model: model?.jobArn === key.JobArn ? model : undefined };
}

/** Waits a few reads for the model of a job that has just finished. */
function waitForNewModel(
  key: BedrockImportedModelKey,
  job: GetModelImportJobOutput | undefined,
  context: Context,
): void {
  const missing = Number(context?.missing ?? 0);
  if (job?.status !== "Completed" || missing >= MISSING_READS) return;
  throw waiting(
    `Bedrock to show the new model ${key.ImportedModelName}`,
    context,
    { missing: missing + 1 },
  );
}

async function readModel(
  key: BedrockImportedModelKey,
  context: Context,
): Promise<GetImportedModelOutput> {
  const { job, model } = await findImport(key);
  if (model) return model;
  const name = key.ImportedModelName;
  if (job?.status === "InProgress") {
    throw waiting(`Bedrock to import ${name}`, context);
  }
  if (context) waitForNewModel(key, job, context);
  // A failed job made no model, so the next deploy can import it again.
  throw new ResourceNotFoundError(
    job?.status === "Failed"
      ? `The import of ${name} failed. ${job.failureMessage ?? ""} Fix the cause, then deploy again.`
      : "BedrockImportedModel was not found",
  );
}
