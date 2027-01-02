// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeActivityOutput } from "@notation/blueprints-aws-sfn";
import { tagsValue } from "src/resources/tags";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { stepFunctionsClient } from "./client";
import {
  arnOf,
  encryptionConfigurationValue,
  nameValue,
  readTags,
  unlessMissing,
  writeTags,
  type EncryptionConfiguration,
} from "./shared";

export type StepFunctionsActivityKey = { Name: string };

export type StepFunctionsActivityUpdateParams = { Tags?: Tags };

export type StepFunctionsActivityCreateParams = StepFunctionsActivityKey &
  StepFunctionsActivityUpdateParams & {
    EncryptionConfiguration?: EncryptionConfiguration;
  };

export type StepFunctionsActivitySchema = {
  Key: StepFunctionsActivityKey;
  CreateParams: StepFunctionsActivityCreateParams;
  UpdateParams: StepFunctionsActivityUpdateParams;
  ReadResult: { ActivityArn: string };
};

const stepFunctionsActivity = resource<StepFunctionsActivitySchema>({
  type: "aws/sfn/StepFunctionsActivity",
  provider: "@notation/aws/resources/sfn",
  deletes: "tasks in progress",
  // CreateActivity can return an activity that already exists.
  requireCreateResult: true,
  // Only a new name replaces an activity, so both can exist.
  replaceCreatesFirst: true,
  // DescribeActivity is eventually consistent, without a limit for how long.
  readLagsCreate: true,
});

const stepFunctionsActivitySchema = stepFunctionsActivity.defineSchema({
  Name: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: nameValue,
  },
  ActivityArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  EncryptionConfiguration: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: encryptionConfigurationValue,
    default: { type: "AWS_OWNED_KEY" },
    rejectReplace: () =>
      "AWS can't change the encryption of an activity. Declare an activity with another ID and name instead, and move its workers to it.",
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
} as const);

/**
 * A Step Functions activity, which workers poll for tasks. Create fails when an
 * activity has the name, and deploy doesn't take it over. Delete ends the tasks
 * that workers hold, and succeeds when the activity is already gone.
 *
 * Follows the blueprint `aws/sfn/activity` at version 1.1.1.
 */
export const StepFunctionsActivity =
  stepFunctionsActivitySchema.defineOperations({
    // CreateActivity returns an existing activity when the request matches it,
    // so create checks for one first. The error is a plain one, because deploy
    // takes over a resource that is reported as existing.
    create: async (params) => {
      const { Name } = params;
      if (await unlessMissing(getActivity(await arnOf("activity", Name)))) {
        throw new Error(existsMessage(Name));
      }
      const stepFunctions = stepFunctionsClient();
      try {
        await stepFunctions.createActivity({
          name: Name,
          encryptionConfiguration: params.EncryptionConfiguration,
          tags: tagList(params.Tags, "key", "value"),
        });
      } catch (error) {
        const known = matchError(error, stepFunctions.createActivity);
        if (known?.kind === "already exists") {
          throw new Error(existsMessage(Name), { cause: error });
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    // EncryptionConfiguration is left out, because a difference in it would
    // replace the activity. AWS can't change it.
    read: async ({ Name }) => {
      const { activityArn } = await getActivity(await arnOf("activity", Name));
      return {
        Name,
        ActivityArn: activityArn,
        Tags: await readTags(activityArn),
      };
    },

    // Only the tags can change.
    update: async ({ Name }, _patch, params) =>
      writeTags(await arnOf("activity", Name), params.Tags ?? {}),

    // A read can still find the activity for a while. Deploy waits, so that the
    // name is free afterwards.
    delete: async ({ Name }, _state, context) =>
      keepContext(context, async () => {
        const activityArn = await arnOf("activity", Name);
        if (!context?.deleting) {
          try {
            await stepFunctionsClient().deleteActivity({ activityArn });
          } catch (error) {
            throw mapToStandardError(error);
          }
        }
        if (await unlessMissing(getActivity(activityArn))) {
          throw waiting("AWS to delete the activity", context, {
            deleting: true,
          });
        }
      }),
  });

export type StepFunctionsActivityInstance = InstanceType<
  typeof StepFunctionsActivity
>;

const existsMessage = (name: string) =>
  `An activity named ${name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the activity. Check it in Step Functions. Delete it and deploy again only if it is yours and no worker uses it.`;

async function getActivity(
  activityArn: string,
): Promise<DescribeActivityOutput> {
  const stepFunctions = stepFunctionsClient();
  try {
    return await stepFunctions.describeActivity({ activityArn });
  } catch (error) {
    const known = matchError(error, stepFunctions.describeActivity);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError("StepFunctionsActivity was not found", {
        cause: error,
      });
    }
    throw mapToStandardError(error, { known });
  }
}
