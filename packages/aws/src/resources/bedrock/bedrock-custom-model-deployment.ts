// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetCustomModelDeploymentOutput } from "@notation/blueprints-aws-bedrock";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { BedrockCustomModel } from "./bedrock-custom-model";
import { bedrockClient } from "./client";
import {
  allPages,
  created,
  deleteAndWait,
  isAwaited,
  isSent,
  isStale,
  readOrMissing,
  readTags,
  refuseTakenName,
  updateSent,
  writeTags,
} from "./shared";

export type BedrockCustomModelDeploymentKey = {
  CustomModelDeploymentArn: string;
};

export type BedrockCustomModelDeploymentUpdateParams = {
  ModelArn: string;
  Tags?: Tags;
};

export type BedrockCustomModelDeploymentCreateParams =
  BedrockCustomModelDeploymentUpdateParams & {
    ModelDeploymentName: string;
    Description?: string;
  };

export type BedrockCustomModelDeploymentSchema = {
  Key: BedrockCustomModelDeploymentKey;
  CreateParams: BedrockCustomModelDeploymentCreateParams;
  UpdateParams: BedrockCustomModelDeploymentUpdateParams;
  ReadResult: {};
};

const bedrockCustomModelDeployment =
  resource<BedrockCustomModelDeploymentSchema>({
    type: "aws/bedrock/BedrockCustomModelDeployment",
    provider: "@notation/aws/resources/bedrock",
    deletes: false,
    untested: true,
    // The blueprint doesn't say how soon a read finds a new deployment.
    readLagsCreate: true,
    // AWS asks for the delete of a model's deployments before that of the model.
    blocksDeleteOf: [BedrockCustomModel.type],
  });

const fixedParam = (name: string) => () =>
  `Bedrock can't change ${name}, and a new deployment would have another ARN, so apps that use this one would fail. Set ${name} back, or declare another deployment with its own ID and name, move your app to it, and then remove this one.`;

const bedrockCustomModelDeploymentSchema =
  bedrockCustomModelDeployment.defineSchema({
    /** The model ID that your app uses. It stays the same for another model. */
    CustomModelDeploymentArn: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    ModelDeploymentName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(
        v.string(),
        v.maxLength(63),
        v.regex(
          /^([0-9a-zA-Z][_-]?)+$/,
          "Expected letters and digits, with single - and _ between them",
        ),
      ),
      rejectReplace: fixedParam("ModelDeploymentName"),
    },
    /** The ARN of the custom model. */
    ModelArn: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.string(),
        v.maxLength(1_011),
        v.regex(
          /^arn:aws[^:]*:bedrock:[a-z0-9-]{1,20}:\d{12}:custom-model\/\S+$/,
          "Expected the ARN of a custom model",
        ),
      ),
    },
    Description: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.pipe(v.string(), v.regex(/^.{1,2048}$/)),
      rejectReplace: fixedParam("Description"),
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      value: v.record(v.string(), v.string()),
      default: {},
    },
  } as const);

/**
 * Untested. Replacement is disabled. Serves a custom model on demand. Create
 * fails when the name is taken.
 *
 * Follows the blueprint `aws/bedrock/custom-model-deployment` at version 1.0.0.
 */
export const BedrockCustomModelDeployment =
  bedrockCustomModelDeploymentSchema.defineOperations({
    create: async (params) => {
      const bedrock = bedrockClient();
      const name = params.ModelDeploymentName;
      const deployments = await allPages(async (nextToken) => {
        const page = await bedrock.listCustomModelDeployments({
          nameContains: name,
          nextToken,
        });
        return {
          entries: page.modelDeploymentSummaries,
          nextToken: page.nextToken,
        };
      });
      refuseTakenName(
        "custom model deployment",
        name,
        deployments.map((entry) => entry.customModelDeploymentName),
      );
      let arn: string | undefined;
      try {
        const output = await bedrock.createCustomModelDeployment({
          modelDeploymentName: name,
          modelArn: params.ModelArn,
          description: params.Description,
          tags: tagList(params.Tags, "key", "value"),
        });
        arn = output.customModelDeploymentArn;
      } catch (error) {
        throw mapToStandardCreateError(error, {
          known: matchError(error, bedrock.createCustomModelDeployment),
        });
      }
      if (!arn) {
        throw new ResourceCreationUnknownError(
          `Bedrock returned no ARN for the new custom model deployment ${name}`,
        );
      }
      return { CustomModelDeploymentArn: created(arn) };
    },

    // The params that can't change are left out.
    read: async ({ CustomModelDeploymentArn: arn }, context) => {
      const live = await readDeployment(arn);
      checkBusy(live, context);
      const failed = hasState(live.status, "failed");
      if (failed && isAwaited(arn, context)) throw failure(live);
      // A failed change to the model that Bedrock reports didn't deploy it. A
      // value that differs makes deploy send the model again.
      const modelFailed =
        updateFailed(live) && live.updateDetails.modelArn === live.modelArn;
      return {
        CustomModelDeploymentArn: arn,
        ModelArn:
          failed || modelFailed ? (null as unknown as string) : live.modelArn,
        Tags: await readTags(arn),
      };
    },

    update: async (key, patch, params, _state, context) =>
      keepContext(context, async () => {
        const arn = key.CustomModelDeploymentArn;
        const live = await readDeployment(arn);
        checkBusy(live, context);
        if (isSent(context)) {
          if (isStale(context, live.lastUpdatedAt)) {
            throw waiting(`Bedrock to update ${nameOf(live)}`, context);
          }
          if (hasState(live.status, "failed") || updateFailed(live)) {
            throw failure(live);
          }
          if (live.modelArn !== params.ModelArn) {
            throw waiting(
              `Bedrock to deploy ${params.ModelArn} to ${nameOf(live)}`,
              context,
            );
          }
        } else if ("ModelArn" in patch) {
          const bedrock = bedrockClient();
          try {
            await bedrock.updateCustomModelDeployment({
              customModelDeploymentIdentifier: arn,
              modelArn: params.ModelArn,
            });
          } catch (error) {
            throw mapToStandardError(error, {
              known: matchError(error, bedrock.updateCustomModelDeployment),
            });
          }
          throw updateSent(nameOf(live), context, live.lastUpdatedAt);
        }
        if ("Tags" in patch) await writeTags(arn, params.Tags);
      }),

    delete: async ({ CustomModelDeploymentArn: arn }, _state, context) =>
      deleteAndWait(`the custom model deployment ${arn}`, context, {
        read: () => findDeployment(arn),
        busy: (live) => (isBusy(live) ? busyText(live) : undefined),
        remove: () =>
          bedrockClient().deleteCustomModelDeployment({
            customModelDeploymentIdentifier: arn,
          }),
      }),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this BedrockCustomModelDeployment would change its ARN, and apps that use the old one would fail."
        : undefined,
  });

export type BedrockCustomModelDeploymentInstance = InstanceType<
  typeof BedrockCustomModelDeployment
>;

type Live = GetCustomModelDeploymentOutput;

const nameOf = (live: Live) =>
  `the custom model deployment ${live.modelDeploymentName}`;

/** AWS documents the states both as `Active` and as `ACTIVE`. */
const hasState = (state: string | undefined, wanted: string) =>
  state?.toLowerCase() === wanted;

const isUpdating = (live: Live) =>
  hasState(live.updateDetails?.updateStatus, "updating");

const updateFailed = (live: Live) =>
  hasState(live.updateDetails?.updateStatus, "updatefailed");

const isBusy = (live: Live) =>
  hasState(live.status, "creating") || isUpdating(live);

const busyText = (live: Live) =>
  `${nameOf(live)}, which is ${isUpdating(live) ? "updating" : "creating"}`;

function checkBusy(live: Live, context: Parameters<typeof waiting>[1]): void {
  if (isBusy(live)) throw waiting(busyText(live), context);
}

const failure = (live: Live) =>
  new Error(
    `Bedrock couldn't deploy ${live.updateDetails?.modelArn ?? live.modelArn} to ${nameOf(live)}. ${live.failureMessage ?? ""} Fix the cause, then deploy again. If that fails too, delete the deployment in Bedrock, and the next deploy makes a new one with another ARN.`,
  );

const findDeployment = (arn: string): Promise<Live | undefined> =>
  readOrMissing(() =>
    bedrockClient().getCustomModelDeployment({
      customModelDeploymentIdentifier: arn,
    }),
  );

async function readDeployment(arn: string): Promise<Live> {
  const live = await findDeployment(arn);
  if (!live) {
    throw new ResourceNotFoundError(
      "BedrockCustomModelDeployment was not found",
    );
  }
  return live;
}
