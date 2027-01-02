// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetProvisionedModelThroughputOutput } from "@notation/blueprints-aws-bedrock";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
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

const values = (
  await optionalPackage(
    "bedrock",
    () =>
      import("@notation/blueprints-aws-bedrock/provisioned-model-throughput"),
  )
).values;

/** Bedrock takes a request without a duration as no commitment. */
const NO_COMMITMENT = "NoCommitment";

type CommitmentDuration =
  typeof NO_COMMITMENT | (typeof values)["commitmentDuration"][number];

export type BedrockProvisionedModelThroughputKey = {
  ProvisionedModelArn: string;
};

export type BedrockProvisionedModelThroughputUpdateParams = {
  ProvisionedModelName: string;
  ModelId: string;
  Tags?: Tags;
};

export type BedrockProvisionedModelThroughputCreateParams =
  BedrockProvisionedModelThroughputUpdateParams & {
    ModelUnits: number;
    CommitmentDuration: CommitmentDuration;
  };

export type BedrockProvisionedModelThroughputSchema = {
  Key: BedrockProvisionedModelThroughputKey;
  CreateParams: BedrockProvisionedModelThroughputCreateParams;
  UpdateParams: BedrockProvisionedModelThroughputUpdateParams;
  ReadResult: { CommitmentExpirationTime?: string };
};

const bedrockProvisionedModelThroughput =
  resource<BedrockProvisionedModelThroughputSchema>({
    type: "aws/bedrock/BedrockProvisionedModelThroughput",
    provider: "@notation/aws/resources/bedrock",
    deletes: "purchased model units",
    untested: true,
    // The blueprint doesn't say how soon a read finds a new throughput.
    readLagsCreate: true,
    // AWS asks for the delete of a model's throughput before that of the model.
    blocksDeleteOf: [BedrockCustomModel.type],
  });

const fixedParam = (name: string) => () =>
  `Bedrock can't change ${name} of a provisioned throughput, and a replacement would buy another one. Set ${name} back, or declare another throughput with its own ID and name, move your app to it, and then remove this one.`;

const isCustom = (modelId: string) => modelId.includes(":custom-model/");

const bedrockProvisionedModelThroughputSchema =
  bedrockProvisionedModelThroughput.defineSchema({
    /** The model ID that your app uses. */
    ProvisionedModelArn: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    ProvisionedModelName: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.string(),
        v.maxLength(63),
        v.regex(
          /^([0-9a-zA-Z][_-]?)+$/,
          "Expected letters and digits, with single - and _ between them",
        ),
      ),
    },
    /**
     * The ID or ARN of a foundation model, or the ARN of a custom model. Only
     * the throughput of a custom model can move to another model.
     */
    ModelId: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.string(),
        v.maxLength(2_048),
        v.regex(
          /^(arn:aws[^:]*:bedrock:[a-z0-9-]{1,20}:(\d{12}:custom-model|:foundation-model)\/\S+|[a-z0-9-]+\.[a-z0-9-.:]+)$/,
          "Expected the ID or ARN of a foundation model, or the ARN of a custom model",
        ),
      ),
    },
    /** How many model units to buy. AWS bills each of them by the hour. */
    ModelUnits: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(v.number(), v.integer(), v.minValue(1)),
      rejectReplace: fixedParam("ModelUnits"),
    },
    /**
     * How long you commit to pay. `OneMonth` and `SixMonths` can't be ended
     * early. `NoCommitment` can be deleted at any time.
     */
    CommitmentDuration: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.picklist([NO_COMMITMENT, ...values.commitmentDuration]),
      rejectReplace: fixedParam("CommitmentDuration"),
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      value: v.record(v.string(), v.string()),
      default: {},
    },
    /** When the commitment ends, as an ISO 8601 date. */
    CommitmentExpirationTime: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const);

/**
 * Untested. Replacement is disabled. Buys capacity for a model, which AWS bills
 * by the hour even if nobody uses it. Create fails when the name is taken.
 * Delete fails until a commitment ends.
 *
 * Follows the blueprint `aws/bedrock/provisioned-model-throughput` at version
 * 1.0.0.
 */
export const BedrockProvisionedModelThroughput =
  bedrockProvisionedModelThroughputSchema.defineOperations({
    create: async (params) => {
      const bedrock = bedrockClient();
      const name = params.ProvisionedModelName;
      // Without this, a deploy after a lost answer could buy the units twice.
      const throughputs = await allPages(async (nextToken) => {
        const page = await bedrock.listProvisionedModelThroughputs({
          nameContains: name,
          nextToken,
        });
        return {
          entries: page.provisionedModelSummaries,
          nextToken: page.nextToken,
        };
      });
      refuseTakenName(
        "provisioned throughput",
        name,
        throughputs.map((entry) => entry.provisionedModelName),
      );
      let arn: string | undefined;
      try {
        const output = await bedrock.createProvisionedModelThroughput({
          provisionedModelName: name,
          modelId: params.ModelId,
          modelUnits: params.ModelUnits,
          commitmentDuration:
            params.CommitmentDuration === NO_COMMITMENT
              ? undefined
              : params.CommitmentDuration,
          tags: tagList(params.Tags, "key", "value"),
        });
        arn = output.provisionedModelArn;
      } catch (error) {
        throw mapToStandardCreateError(error, {
          known: matchError(error, bedrock.createProvisionedModelThroughput),
        });
      }
      if (!arn) {
        throw new ResourceCreationUnknownError(
          `Bedrock returned no ARN for the new provisioned throughput ${name}. Check in Bedrock whether you pay for it.`,
        );
      }
      return { ProvisionedModelArn: created(arn) };
    },

    // The params that can't change are left out.
    read: async ({ ProvisionedModelArn: arn }, context, params) => {
      const live = await readThroughput(arn);
      checkBusy(live, context);
      const failed = live.status === "Failed";
      if (failed && isAwaited(arn, context)) throw failure(live);
      return {
        ProvisionedModelArn: arn,
        // A name that differs makes deploy try a failed change again.
        ProvisionedModelName: failed
          ? (null as unknown as string)
          : live.provisionedModelName,
        ModelId: observedModel(live, params?.ModelId),
        Tags: await readTags(arn),
        CommitmentExpirationTime: expiration(live)?.toISOString(),
      };
    },

    update: async (key, patch, params, _state, context) =>
      keepContext(context, async () => {
        const arn = key.ProvisionedModelArn;
        const live = await readThroughput(arn);
        checkBusy(live, context);
        const moves = observedModel(live, params.ModelId) !== params.ModelId;
        const renames =
          live.provisionedModelName !== params.ProvisionedModelName;
        if (isSent(context)) {
          if (isStale(context, live.lastModifiedTime)) {
            throw waiting(`Bedrock to update ${nameOf(live)}`, context);
          }
          if (live.status === "Failed") throw failure(live);
          if (moves || renames) {
            throw waiting(
              `Bedrock to change ${moves ? "the model" : "the name"} of ${nameOf(live)}. ${live.failureMessage ?? ""}`.trim(),
              context,
            );
          }
        } else if (moves || renames || live.status === "Failed") {
          const bedrock = bedrockClient();
          try {
            await bedrock.updateProvisionedModelThroughput({
              provisionedModelId: arn,
              desiredProvisionedModelName: params.ProvisionedModelName,
              // Bedrock refuses a model for the throughput of a base model.
              desiredModelId: moves ? params.ModelId : undefined,
            });
          } catch (error) {
            throw mapToStandardError(error, {
              known: matchError(
                error,
                bedrock.updateProvisionedModelThroughput,
              ),
            });
          }
          throw updateSent(nameOf(live), context, live.lastModifiedTime);
        }
        if ("Tags" in patch) await writeTags(arn, params.Tags);
      }),

    delete: async ({ ProvisionedModelArn: arn }, _state, context) =>
      deleteAndWait(`the provisioned throughput ${arn}`, context, {
        read: () => findThroughput(arn),
        busy: (live) => (isBusy(live) ? busyText(live) : undefined),
        remove: async (live) => {
          const end = expiration(live);
          if (end && end.getTime() > Date.now()) {
            throw new ResourceDeletionRefusedError(
              `You committed to pay for ${nameOf(live)} until ${end.toISOString()}, and AWS doesn't delete it before then. Keep it in your code until that day.`,
            );
          }
          await bedrockClient().deleteProvisionedModelThroughput({
            provisionedModelId: arn,
          });
        },
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing this BedrockProvisionedModelThroughput would delete its model units and buy new ones.";
      }
      const before = previous.ModelId;
      // An output that isn't known yet is never the same foundation model.
      return desired &&
        typeof before === "string" &&
        !isCustom(before) &&
        desired.ModelId !== before
        ? fixedParam("ModelId")()
        : undefined;
    },
  });

export type BedrockProvisionedModelThroughputInstance = InstanceType<
  typeof BedrockProvisionedModelThroughput
>;

type Live = GetProvisionedModelThroughputOutput;

const nameOf = (live: Live) =>
  `the provisioned throughput ${live.provisionedModelName}`;

const isBusy = (live: Live) =>
  live.status === "Creating" || live.status === "Updating";

const busyText = (live: Live) => `${nameOf(live)}, which is ${live.status}`;

function checkBusy(live: Live, context: Parameters<typeof waiting>[1]): void {
  if (isBusy(live)) throw waiting(busyText(live), context);
}

const failure = (live: Live) =>
  new Error(
    `Bedrock reports Failed for ${nameOf(live)}. ${live.failureMessage ?? ""} Fix the cause, then deploy again. If that fails too, delete it in Bedrock, and the next deploy buys a new one.`,
  );

/** Returns when the commitment ends, or undefined without a commitment. */
const expiration = (live: Live): Date | undefined =>
  live.commitmentDuration && live.commitmentExpirationTime
    ? new Date(live.commitmentExpirationTime)
    : undefined;

/**
 * Returns the live model, or that of config if both are foundation models.
 * Bedrock can't change a foundation model, and it returns the ARN for an ID.
 */
const observedModel = (live: Live, wanted: string | undefined) =>
  wanted !== undefined && !isCustom(wanted) && !isCustom(live.modelArn)
    ? wanted
    : live.modelArn;

const findThroughput = (arn: string): Promise<Live | undefined> =>
  readOrMissing(() =>
    bedrockClient().getProvisionedModelThroughput({ provisionedModelId: arn }),
  );

async function readThroughput(arn: string): Promise<Live> {
  const live = await findThroughput(arn);
  if (!live) {
    throw new ResourceNotFoundError(
      "BedrockProvisionedModelThroughput was not found",
    );
  }
  return live;
}
