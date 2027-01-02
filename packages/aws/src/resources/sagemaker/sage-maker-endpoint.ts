// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import type { CreateEndpointInput } from "@notation/blueprints-aws-sagemaker";
import { optionalPackage } from "src/resources/utils/optional-package";
import { change } from "src/resources/utils/calls";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext } from "src/resources/utils/wait";
import { sageMakerClient } from "./client";
import { findEndpointConfig } from "./endpoint-config";
import {
  checkSettled,
  createNew,
  deleteAndWait,
  findLive,
  fixedParam,
  readTags,
  resourceName,
  STALE_READS,
  tagsParam,
  text,
  waitingLong,
  waitsSince,
  whole,
  writeTags,
} from "./shared";

const values = (
  await optionalPackage(
    "sagemaker",
    () => import("@notation/blueprints-aws-sagemaker/endpoint"),
  )
).values;

const ROUTING =
  "DeploymentConfig.BlueGreenUpdatePolicy.TrafficRoutingConfiguration";
const capacity = v.strictObject({
  Type: v.picklist(values[`${ROUTING}.CanarySize.Type`]),
  Value: whole(1),
});
const seconds = whole(0);

const deploymentConfig = v.pipe(
  v.strictObject({
    BlueGreenUpdatePolicy: v.optional(
      v.strictObject({
        TrafficRoutingConfiguration: v.strictObject({
          Type: v.picklist(values[`${ROUTING}.Type`]),
          WaitIntervalInSeconds: seconds,
          CanarySize: v.optional(capacity),
          LinearStepSize: v.optional(capacity),
        }),
        TerminationWaitInSeconds: v.optional(seconds),
        MaximumExecutionTimeoutInSeconds: v.optional(seconds),
      }),
    ),
    RollingUpdatePolicy: v.optional(
      v.strictObject({
        MaximumBatchSize: capacity,
        WaitIntervalInSeconds: seconds,
        MaximumExecutionTimeoutInSeconds: v.optional(seconds),
        RollbackMaximumBatchSize: v.optional(capacity),
      }),
    ),
    AutoRollbackConfiguration: v.optional(
      v.strictObject({
        Alarms: v.optional(
          v.array(v.strictObject({ AlarmName: v.optional(text) })),
        ),
      }),
    ),
  }),
  v.check(
    (config) =>
      config.BlueGreenUpdatePolicy === undefined ||
      config.RollingUpdatePolicy === undefined,
    "Expected a BlueGreenUpdatePolicy or a RollingUpdatePolicy, not both",
  ),
);

export type SageMakerEndpointKey = { EndpointName: string };

export type SageMakerEndpointUpdateParams = {
  EndpointConfigName: string;
  DeploymentConfig?: v.InferOutput<typeof deploymentConfig>;
  RetainAllVariantProperties?: boolean;
  Tags?: Tags;
};

export type SageMakerEndpointCreateParams = SageMakerEndpointKey &
  SageMakerEndpointUpdateParams;

export type SageMakerEndpointSchema = {
  Key: SageMakerEndpointKey;
  CreateParams: SageMakerEndpointCreateParams;
  UpdateParams: SageMakerEndpointUpdateParams;
  ReadResult: { EndpointArn?: string };
};

const CHANGING = ["Creating", "Updating", "SystemUpdating", "RollingBack"];

/**
 * Untested. Replacement is disabled. An HTTPS endpoint that answers requests
 * with a model. Create fails when one with the name exists. A new
 * `EndpointConfigName` updates the endpoint in place, without downtime.
 *
 * Follows the blueprint `aws/sagemaker/endpoint` at version 1.0.0.
 */
export const SageMakerEndpoint = resource<SageMakerEndpointSchema>({
  type: "aws/sagemaker/SageMakerEndpoint",
  provider: "@notation/aws/resources/sagemaker",
  deletes: "the hosting of the models that answer its requests",
  requireCreateResult: true,
  untested: true,
  // It doesn't block the delete of its configuration. Otherwise, deploy would
  // take down the endpoint to replace the configuration.
})
  .defineSchema({
    EndpointName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: resourceName,
      rejectReplace: fixedParam("an endpoint", "EndpointName"),
    },
    /** The configuration to serve. It has to exist before the update. */
    EndpointConfigName: {
      propertyType: "param",
      presence: "required",
      value: resourceName,
    },
    /**
     * How an update moves the traffic, and when it rolls back. A change takes
     * effect with the next change of `EndpointConfigName`.
     */
    DeploymentConfig: {
      propertyType: "param",
      presence: "optional",
      value: deploymentConfig,
    },
    /**
     * Whether an update keeps the live weights and instance counts of the
     * variants, such as those that auto scaling set. Otherwise it resets them
     * to those of the new configuration.
     */
    RetainAllVariantProperties: {
      propertyType: "param",
      presence: "optional",
      value: v.boolean(),
    },
    Tags: tagsParam,
    EndpointArn: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async (params) => {
      await requireConfig(params.EndpointConfigName);
      await createNew(
        nameOf(params),
        () => find(params),
        () =>
          withConfig(params.EndpointConfigName, () =>
            sageMakerClient().createEndpoint({
              EndpointName: params.EndpointName,
              EndpointConfigName: params.EndpointConfigName,
              DeploymentConfig:
                params.DeploymentConfig as CreateEndpointInput["DeploymentConfig"],
              Tags: tagList(params.Tags, "Key", "Value"),
            }),
          ),
      );
    },

    // An endpoint returns only the deployment config of its last update.
    read: async (key, context) => {
      const live = await read(key);
      checkEndpoint(key, live, context);
      return {
        EndpointName: key.EndpointName,
        EndpointConfigName: live.EndpointConfigName,
        Tags: await readTags(live.EndpointArn),
        EndpointArn: live.EndpointArn,
      };
    },

    update: (key, patch, params, _state, context) =>
      keepContext(context, async () => {
        const live = await read(key);
        checkEndpoint(key, live, context);
        const wanted = params.EndpointConfigName;
        const sent = context?.sentAt !== undefined;
        if (
          "EndpointConfigName" in patch &&
          live.EndpointConfigName !== wanted
        ) {
          if (sent) {
            if (waitsSince(context, "sentAt") <= STALE_READS) {
              throw waitingLong(`SageMaker to update ${nameOf(key)}`, context);
            }
            throw new Error(
              `SageMaker didn't move ${nameOf(key)} to ${wanted}. It still serves ${live.EndpointConfigName}, so the update was probably rolled back.${live.FailureReason ? ` ${live.FailureReason}` : ""} Fix the cause, then deploy again.`,
            );
          }
          await requireConfig(wanted);
          await change(() =>
            withConfig(wanted, () =>
              sageMakerClient().updateEndpoint({
                EndpointName: key.EndpointName,
                EndpointConfigName: wanted,
                DeploymentConfig:
                  params.DeploymentConfig as CreateEndpointInput["DeploymentConfig"],
                RetainAllVariantProperties: params.RetainAllVariantProperties,
              }),
            ),
          );
          throw waitingLong(`SageMaker to update ${nameOf(key)}`, context, {
            sentAt: Number(context?.waits ?? 0),
          });
        }
        if (sent && live.EndpointStatus !== "InService") {
          throw new Error(
            `${nameOf(key)} is ${live.EndpointStatus} after the update.${live.FailureReason ? ` ${live.FailureReason}` : ""} Check it in SageMaker before you deploy again.`,
          );
        }
        if ("Tags" in patch) await writeTags(live.EndpointArn, params.Tags);
      }),

    delete: (key, _state, context) =>
      deleteAndWait(nameOf(key), context, {
        find: async () => {
          const live = await find(key);
          return live && stateOf(live);
        },
        changing: CHANGING,
        remove: () =>
          sageMakerClient().deleteEndpoint({ EndpointName: key.EndpointName }),
      }),
  });

export type SageMakerEndpointInstance = InstanceType<typeof SageMakerEndpoint>;

type Live = NonNullable<Awaited<ReturnType<typeof find>>>;

const nameOf = (key: SageMakerEndpointKey) =>
  `the endpoint ${key.EndpointName}`;

const stateOf = (live: Live) => ({
  status: live.EndpointStatus,
  reason: live.FailureReason,
});

const find = ({ EndpointName }: SageMakerEndpointKey) => {
  const sageMaker = sageMakerClient();
  return findLive(() => sageMaker.describeEndpoint({ EndpointName }), {
    name: EndpointName,
    page: async (NextToken) => {
      const output = await sageMaker.listEndpoints({
        NameContains: EndpointName,
        NextToken,
      });
      return {
        names: (output.Endpoints ?? []).map((entry) => entry.EndpointName),
        next: output.NextToken,
      };
    },
  });
};

async function read(key: SageMakerEndpointKey) {
  const live = await find(key);
  if (!live) throw new ResourceNotFoundError("SageMakerEndpoint was not found");
  return live;
}

/** An endpoint whose rollback failed can serve a mix of configurations. */
const checkEndpoint = (
  key: SageMakerEndpointKey,
  live: Live,
  context: Parameters<typeof checkSettled>[3],
) =>
  checkSettled(
    nameOf(key),
    stateOf(live),
    {
      changing: [...CHANGING, "Deleting"],
      failed: ["Failed", "UpdateRollbackFailed"],
    },
    context,
  );

// The errors have no context, because deploy has changed nothing by then.
const missingConfig = (config: string, cause?: unknown) =>
  new ResourceOperationPendingError(
    `Waiting for SageMaker to find the endpoint configuration ${config}`,
    { retryAfterMs: 5_000, cause },
  );

/** Waits until SageMaker finds the configuration, which can be new. */
async function requireConfig(config: string): Promise<void> {
  if (!(await findEndpointConfig(config))) throw missingConfig(config);
}

/** Makes a call that SageMaker refuses while it can't find a configuration. */
async function withConfig<T>(
  config: string,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (
      error instanceof Error &&
      /could not find endpoint configuration/i.test(error.message)
    ) {
      throw missingConfig(config, error);
    }
    throw error;
  }
}
