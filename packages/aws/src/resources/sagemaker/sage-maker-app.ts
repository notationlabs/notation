// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { DescribeAppInput } from "@notation/blueprints-aws-sagemaker";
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
  text,
  writeTags,
} from "./shared";
import { resourceSpec } from "./studio-settings";

const values = (
  await optionalPackage(
    "sagemaker",
    () => import("@notation/blueprints-aws-sagemaker/app"),
  )
).values;

type AppType = (typeof values)["AppType"][number];

/** One of the two names is set. The other one is an empty string. */
export type SageMakerAppKey = {
  DomainId: string;
  UserProfileName?: string;
  SpaceName?: string;
  AppType: AppType;
  AppName: string;
};

export type SageMakerAppCreateParams = SageMakerAppKey & {
  ResourceSpec?: v.InferOutput<typeof resourceSpec>;
  RecoveryMode?: boolean;
  Tags?: Tags;
};

export type SageMakerAppSchema = {
  Key: SageMakerAppKey;
  CreateParams: SageMakerAppCreateParams;
  UpdateParams: { Tags?: Tags };
  ReadResult: { AppArn?: string };
};

const KIND = "a Studio app";

const owner = {
  propertyType: "param",
  presence: "optional",
  immutable: true,
  secondaryKey: true,
  default: "",
  value: v.union([v.literal(""), resourceName]),
} as const;

/**
 * Untested. Replacement is disabled. A running app in a Studio domain, for a
 * user profile or a space. Create starts an instance, and fails when the app
 * exists. An app that SageMaker lists as deleted counts as missing.
 *
 * Follows the blueprint `aws/sagemaker/app` at version 1.0.0.
 */
export const SageMakerApp = resource<SageMakerAppSchema>({
  type: "aws/sagemaker/SageMakerApp",
  provider: "@notation/aws/resources/sagemaker",
  deletes: "running kernels and unsaved work",
  requireCreateResult: true,
  untested: true,
  // AWS says to delete the apps of a profile or a space before it, and both of
  // them before their domain.
  blocksDeleteOf: [
    "aws/sagemaker/SageMakerSpace",
    "aws/sagemaker/SageMakerUserProfile",
    "aws/sagemaker/SageMakerDomain",
  ],
})
  .defineSchema({
    DomainId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: text,
      rejectReplace: fixedParam(KIND, "DomainId"),
    },
    /** The profile that the app belongs to. Set this or `SpaceName`. */
    UserProfileName: {
      ...owner,
      rejectReplace: fixedParam(KIND, "UserProfileName"),
    },
    /** The space that the app belongs to. Set this or `UserProfileName`. */
    SpaceName: { ...owner, rejectReplace: fixedParam(KIND, "SpaceName") },
    AppType: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: v.picklist(values.AppType),
      rejectReplace: fixedParam(KIND, "AppType"),
    },
    AppName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: resourceName,
      rejectReplace: fixedParam(KIND, "AppName"),
    },
    /** The instance type and the image of the app. */
    ResourceSpec: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: resourceSpec,
      rejectReplace: fixedParam(KIND, "ResourceSpec"),
    },
    RecoveryMode: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.boolean(),
      rejectReplace: fixedParam(KIND, "RecoveryMode"),
    },
    Tags: tagsParam,
    AppArn: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async (params) => {
      const problem = invalidOwner(params);
      if (problem) throw new Error(problem);
      await createNew(
        nameOf(params),
        () => find(params),
        () =>
          sageMakerClient().createApp({
            ...keyRequest(params),
            ResourceSpec: params.ResourceSpec,
            RecoveryMode: params.RecoveryMode,
            Tags: tagList(params.Tags, "Key", "Value"),
          }),
      );
    },

    // The params that can't change are left out.
    read: async (key, context) => {
      const live = await read(key);
      checkSettled(
        nameOf(key),
        { status: live.Status, reason: live.FailureReason },
        { changing: ["Pending", "Deleting"], failed: ["Failed"] },
        context,
      );
      return {
        ...key,
        Tags: await readTags(live.AppArn),
        AppArn: live.AppArn,
      };
    },

    update: async (key, patch, params) => {
      if (!("Tags" in patch)) return;
      await writeTags((await read(key)).AppArn, params.Tags);
    },

    delete: (key, _state, context) =>
      deleteAndWait(nameOf(key), context, {
        find: async () => {
          const live = await find(key);
          return live && { status: live.Status, reason: live.FailureReason };
        },
        changing: ["Pending"],
        remove: () => sageMakerClient().deleteApp(keyRequest(key)),
      }),

    rejectChange: (_previous, desired, { replace }) =>
      replace || !desired ? undefined : invalidOwner(desired),
  });

export type SageMakerAppInstance = InstanceType<typeof SageMakerApp>;

const invalidOwner = (key: SageMakerAppKey) =>
  Boolean(key.UserProfileName) === Boolean(key.SpaceName)
    ? "Set either UserProfileName or SpaceName of a Studio app."
    : undefined;

const nameOf = (key: SageMakerAppKey) =>
  `the ${key.AppType} app ${key.AppName} of ${key.SpaceName ? `the space ${key.SpaceName}` : `the user profile ${key.UserProfileName}`}`;

/** The types need one of the owners, which `invalidOwner` checks. */
const keyRequest = (key: SageMakerAppKey) =>
  ({
    DomainId: key.DomainId,
    UserProfileName: key.UserProfileName || undefined,
    SpaceName: key.SpaceName || undefined,
    AppType: key.AppType,
    AppName: key.AppName,
  }) as DescribeAppInput;

/** SageMaker still describes an app for a day after it is gone. */
async function find(key: SageMakerAppKey) {
  const live = await findLive(() =>
    sageMakerClient().describeApp(keyRequest(key)),
  );
  return live?.Status === "Deleted" ? undefined : live;
}

async function read(key: SageMakerAppKey) {
  const live = await find(key);
  if (!live) throw new ResourceNotFoundError("SageMakerApp was not found");
  return live;
}
