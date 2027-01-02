// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import { lambdaClient } from "src/resources/utils/aws-clients";
import { orMissing, readOrMissing, remove } from "src/resources/utils/calls";
import { mapToStandardError } from "src/resources/utils/errors";
import { iamPropagationError } from "src/resources/utils/lambda-mutation";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";
import { LambdaFunction } from "./lambda";
import { createError, existsError, functionName, qualifier } from "./shared";

const destination = v.strictObject({
  /** The ARN of a queue, topic, function, event bus or, on failure, a bucket. */
  Destination: v.pipe(
    v.string(),
    v.maxLength(350),
    v.regex(
      /^(arn:aws[a-zA-Z0-9-]*:|kafka:\/\/)./,
      "Expected an ARN or a kafka:// address",
    ),
  ),
});

const destinationConfig = v.pipe(
  v.strictObject({
    OnSuccess: v.optional(destination),
    OnFailure: v.optional(destination),
  }),
  v.check(
    ({ OnSuccess, OnFailure }) => Boolean(OnSuccess ?? OnFailure),
    "Expected OnSuccess or OnFailure. Leave out DestinationConfig for no destination",
  ),
);

export type LambdaFunctionEventInvokeConfigKey = {
  FunctionName: string;
  Qualifier: string;
};

export type LambdaFunctionEventInvokeConfigUpdateParams = {
  MaximumRetryAttempts?: number;
  MaximumEventAgeInSeconds?: number;
  DestinationConfig?: v.InferOutput<typeof destinationConfig>;
};

export type LambdaFunctionEventInvokeConfigSchema = {
  Key: LambdaFunctionEventInvokeConfigKey;
  CreateParams: LambdaFunctionEventInvokeConfigKey &
    LambdaFunctionEventInvokeConfigUpdateParams;
  UpdateParams: LambdaFunctionEventInvokeConfigUpdateParams;
  ReadResult: {};
};

const lambdaFunctionEventInvokeConfig =
  resource<LambdaFunctionEventInvokeConfigSchema>({
    type: "aws/lambda/LambdaFunctionEventInvokeConfig",
    provider: "@notation/aws/resources",
    deletes: false,
    // PutFunctionEventInvokeConfig replaces a config that exists, whoever
    // wrote it.
    requireCreateResult: true,
    // Lambda deletes the configs of a function some time after the function. A
    // new function that gets the name before that keeps them. Deploy doesn't
    // rely on which comes first, and creates the config again.
    blocksDeleteOf: [LambdaFunction.type],
  });

const lambdaFunctionEventInvokeConfigSchema =
  lambdaFunctionEventInvokeConfig.defineSchema({
    FunctionName: {
      propertyType: "param",
      presence: "required",
      secondaryKey: true,
      immutable: true,
      value: functionName,
    },
    /**
     * An alias or a version, or `$LATEST` for the function itself, whose config
     * applies to calls without a qualifier.
     */
    Qualifier: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.union([v.literal("$LATEST"), qualifier]),
    },
    /** How often Lambda calls the function again after an error. */
    MaximumRetryAttempts: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(2)),
      default: 2,
    },
    /** How long Lambda keeps an event that the function hasn't processed. */
    MaximumEventAgeInSeconds: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.number(),
        v.integer(),
        v.minValue(60),
        v.maxValue(21_600),
      ),
      default: 21_600,
    },
    /** Where Lambda sends the result of each event. */
    DestinationConfig: {
      propertyType: "param",
      presence: "optional",
      value: destinationConfig,
    },
  } as const);

/**
 * What Lambda does with the asynchronous calls of a function, a version or an
 * alias: how often it tries again, how long it keeps an event, and where it
 * sends the result. Create fails when a config exists. Delete brings back
 * Lambda's defaults.
 *
 * Follows the blueprint `aws/lambda/function-event-invoke-config` at version
 * 1.0.0.
 */
export const LambdaFunctionEventInvokeConfig =
  lambdaFunctionEventInvokeConfigSchema.defineOperations({
    // Lambda has no conditional write for the config. A config that someone
    // writes between the read and the put is lost.
    create: async (params) => {
      if (await orMissing(getConfig(params))) {
        throw existsError(
          `An asynchronous invocation config of ${params.FunctionName}:${params.Qualifier}`,
        );
      }
      try {
        await putConfig(params);
      } catch (error) {
        throw iamPropagationError(error) ?? createError(error);
      }
    },

    read: async ({ FunctionName, Qualifier }) => {
      const live = await getConfig({ FunctionName, Qualifier });
      return {
        FunctionName,
        Qualifier,
        MaximumRetryAttempts: live.MaximumRetryAttempts ?? 2,
        MaximumEventAgeInSeconds: live.MaximumEventAgeInSeconds ?? 21_600,
        DestinationConfig: destinationsOf(live.DestinationConfig),
      };
    },

    // The put removes what the request leaves out.
    update: async (key, patch, params) => {
      const live = await getConfig(key);
      const unset = unsetSettings(
        patch,
        params,
        { DestinationConfig: destinationsOf(live.DestinationConfig) },
        ["DestinationConfig"],
      );
      try {
        await putConfig({ ...params, ...unset, ...key });
      } catch (error) {
        throw (
          iamPropagationError(error) ??
          explainUnsetSettings(mapToStandardError(error), unset)
        );
      }
    },

    delete: (key) =>
      remove(() => lambdaClient().deleteFunctionEventInvokeConfig(target(key))),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this LambdaFunctionEventInvokeConfig would bring back Lambda's defaults for the calls that it covers now, so failed events without a destination would be lost. Declare another LambdaFunctionEventInvokeConfig with its own ID, then remove this one when nothing makes those calls."
        : undefined,
  });

export type LambdaFunctionEventInvokeConfigInstance = InstanceType<
  typeof LambdaFunctionEventInvokeConfig
>;

const target = ({
  FunctionName,
  Qualifier,
}: LambdaFunctionEventInvokeConfigKey) => ({
  FunctionName,
  ...(Qualifier !== "$LATEST" && { Qualifier }),
});

const getConfig = (key: LambdaFunctionEventInvokeConfigKey) =>
  readOrMissing("LambdaFunctionEventInvokeConfig", () =>
    lambdaClient().getFunctionEventInvokeConfig(target(key)),
  );

// Lambda refuses a put without any setting, so this one always names the
// defaults that a put without them has.
const putConfig = (
  params: LambdaFunctionEventInvokeConfigSchema["CreateParams"],
) =>
  lambdaClient().putFunctionEventInvokeConfig({
    ...target(params),
    MaximumRetryAttempts: params.MaximumRetryAttempts ?? 2,
    MaximumEventAgeInSeconds: params.MaximumEventAgeInSeconds ?? 21_600,
    DestinationConfig: params.DestinationConfig,
  });

type LiveDestinations = {
  OnSuccess?: { Destination?: string };
  OnFailure?: { Destination?: string };
};

/** Leaves out a destination without an address, which means none. */
function destinationsOf(
  live: LiveDestinations = {},
): v.InferOutput<typeof destinationConfig> | undefined {
  const success = live.OnSuccess?.Destination;
  const failure = live.OnFailure?.Destination;
  if (!success && !failure) return undefined;
  return {
    ...(success && { OnSuccess: { Destination: success } }),
    ...(failure && { OnFailure: { Destination: failure } }),
  };
}
