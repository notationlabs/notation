// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList, type Tags } from "src/resources/utils/tags";
import { sageMakerClient } from "./client";
import {
  checkSettled,
  createNew,
  deleteAndWait,
  findLive,
  fixedParam,
  readTags,
  resourceName,
  tagsParam,
  writeTags,
} from "./shared";

const values = (
  await optionalPackage(
    "sagemaker",
    () => import("@notation/blueprints-aws-sagemaker/model-package-group"),
  )
).values;

const managedConfiguration = v.strictObject({
  ManagedStorageType: v.optional(
    v.picklist(values["ManagedConfiguration.ManagedStorageType"]),
  ),
});

export type SageMakerModelPackageGroupKey = { ModelPackageGroupName: string };

export type SageMakerModelPackageGroupCreateParams =
  SageMakerModelPackageGroupKey & {
    ModelPackageGroupDescription?: string;
    ManagedConfiguration?: v.InferOutput<typeof managedConfiguration>;
    Tags?: Tags;
  };

export type SageMakerModelPackageGroupSchema = {
  Key: SageMakerModelPackageGroupKey;
  CreateParams: SageMakerModelPackageGroupCreateParams;
  UpdateParams: { Tags?: Tags };
  ReadResult: { ModelPackageGroupArn?: string };
};

const KIND = "a model package group";
const CHANGING = ["Pending", "InProgress"];

/**
 * Untested. Replacement is disabled. A group of the versions of a model in the
 * model registry. Create fails when a group with the name exists.
 *
 * Follows the blueprint `aws/sagemaker/model-package-group` at version 1.0.0.
 */
export const SageMakerModelPackageGroup =
  resource<SageMakerModelPackageGroupSchema>({
    type: "aws/sagemaker/SageMakerModelPackageGroup",
    provider: "@notation/aws/resources/sagemaker",
    deletes: "registered model versions",
    requireCreateResult: true,
    untested: true,
  })
    .defineSchema({
      ModelPackageGroupName: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        immutable: true,
        value: resourceName,
        rejectReplace: fixedParam(KIND, "ModelPackageGroupName"),
      },
      ModelPackageGroupDescription: {
        propertyType: "param",
        presence: "optional",
        immutable: true,
        value: v.pipe(v.string(), v.maxLength(1024)),
        rejectReplace: fixedParam(KIND, "ModelPackageGroupDescription"),
      },
      ManagedConfiguration: {
        propertyType: "param",
        presence: "optional",
        immutable: true,
        value: managedConfiguration,
        rejectReplace: fixedParam(KIND, "ManagedConfiguration"),
      },
      Tags: tagsParam,
      ModelPackageGroupArn: {
        propertyType: "computed",
        presence: "optional",
        value: v.string(),
      },
    } as const)
    .defineOperations({
      create: async (params) => {
        await createNew(
          nameOf(params),
          () => find(params),
          () =>
            sageMakerClient().createModelPackageGroup({
              ModelPackageGroupName: params.ModelPackageGroupName,
              ModelPackageGroupDescription: params.ModelPackageGroupDescription,
              ManagedConfiguration: params.ManagedConfiguration,
              Tags: tagList(params.Tags, "Key", "Value"),
            }),
        );
      },

      // The params that can't change are left out.
      read: async (key, context) => {
        const live = await read(key);
        checkSettled(
          nameOf(key),
          { status: live.ModelPackageGroupStatus },
          { changing: [...CHANGING, "Deleting"], failed: ["Failed"] },
          context,
        );
        return {
          ModelPackageGroupName: key.ModelPackageGroupName,
          Tags: await readTags(live.ModelPackageGroupArn),
          ModelPackageGroupArn: live.ModelPackageGroupArn,
        };
      },

      update: async (key, patch, params) => {
        if (!("Tags" in patch)) return;
        await writeTags((await read(key)).ModelPackageGroupArn, params.Tags);
      },

      delete: (key, _state, context) =>
        deleteAndWait(nameOf(key), context, {
          find: async () => {
            const live = await find(key);
            return live && { status: live.ModelPackageGroupStatus };
          },
          changing: CHANGING,
          remove: () =>
            sageMakerClient().deleteModelPackageGroup({
              ModelPackageGroupName: key.ModelPackageGroupName,
            }),
          advice: "Check whether the group still has model versions.",
        }),
    });

export type SageMakerModelPackageGroupInstance = InstanceType<
  typeof SageMakerModelPackageGroup
>;

const nameOf = (key: SageMakerModelPackageGroupKey) =>
  `the model package group ${key.ModelPackageGroupName}`;

const find = ({ ModelPackageGroupName }: SageMakerModelPackageGroupKey) => {
  const sageMaker = sageMakerClient();
  return findLive(
    () => sageMaker.describeModelPackageGroup({ ModelPackageGroupName }),
    {
      name: ModelPackageGroupName,
      page: async (NextToken) => {
        const output = await sageMaker.listModelPackageGroups({
          NameContains: ModelPackageGroupName,
          NextToken,
        });
        return {
          names: (output.ModelPackageGroupSummaryList ?? []).map(
            (entry) => entry.ModelPackageGroupName,
          ),
          next: output.NextToken,
        };
      },
    },
  );
};

async function read(key: SageMakerModelPackageGroupKey) {
  const live = await find(key);
  if (!live) {
    throw new ResourceNotFoundError("SageMakerModelPackageGroup was not found");
  }
  return live;
}
