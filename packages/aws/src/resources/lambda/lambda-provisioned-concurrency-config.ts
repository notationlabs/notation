// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetProvisionedConcurrencyConfigOutput } from "@notation/blueprints-aws-lambda";
import { lambdaClient } from "src/resources/utils/aws-clients";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import { keepContext, waiting } from "src/resources/utils/wait";
import { LambdaFunction } from "./lambda";
import { createError, existsError, functionName, qualifier } from "./shared";

export type LambdaProvisionedConcurrencyConfigKey = {
  FunctionName: string;
  Qualifier: string;
};

export type LambdaProvisionedConcurrencyConfigUpdateParams = {
  ProvisionedConcurrentExecutions: number;
};

export type LambdaProvisionedConcurrencyConfigSchema = {
  Key: LambdaProvisionedConcurrencyConfigKey;
  CreateParams: LambdaProvisionedConcurrencyConfigKey &
    LambdaProvisionedConcurrencyConfigUpdateParams;
  UpdateParams: LambdaProvisionedConcurrencyConfigUpdateParams;
  ReadResult: {};
};

const lambdaProvisionedConcurrencyConfig =
  resource<LambdaProvisionedConcurrencyConfigSchema>({
    type: "aws/lambda/LambdaProvisionedConcurrencyConfig",
    provider: "@notation/aws/resources",
    deletes: false,
    untested: true,
    // PutProvisionedConcurrencyConfig replaces a config that exists, whoever
    // wrote it.
    requireCreateResult: true,
    // Lambda deletes the versions and aliases of a function with it, and the
    // config belongs to one of them.
    blocksDeleteOf: [LambdaFunction.type],
  });

const lambdaProvisionedConcurrencyConfigSchema =
  lambdaProvisionedConcurrencyConfig.defineSchema({
    FunctionName: {
      propertyType: "param",
      presence: "required",
      secondaryKey: true,
      immutable: true,
      value: functionName,
    },
    /** An alias or a published version. `$LATEST` can't have a config. */
    Qualifier: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: qualifier,
    },
    /** How many instances of the function Lambda keeps ready. */
    ProvisionedConcurrentExecutions: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(v.number(), v.integer(), v.minValue(1)),
    },
  } as const);

/**
 * Untested. Replacement is disabled. The instances that Lambda keeps ready for
 * an alias or a version of a function. AWS bills them until the delete. Create
 * fails when a config exists. Deploy waits until the instances are ready, and
 * fails with Lambda's reason if it can't start them.
 *
 * Follows the blueprint `aws/lambda/provisioned-concurrency-config` at version
 * 1.0.0.
 */
export const LambdaProvisionedConcurrencyConfig =
  lambdaProvisionedConcurrencyConfigSchema.defineOperations({
    // It doesn't wait, so that deploy records the config, which costs money,
    // before the read waits for it. Lambda has no conditional write for it: a
    // config that someone writes between the read and the put is lost.
    create: async (params) => {
      if (await orMissing(getConfig(params))) {
        throw existsError(`Provisioned concurrency for ${nameOf(params)}`);
      }
      try {
        await lambdaClient().putProvisionedConcurrencyConfig(params);
      } catch (error) {
        throw createError(error);
      }
      unchecked.add(nameOf(params));
    },

    read: ({ FunctionName, Qualifier }, context) =>
      keepContext(context, async () => {
        const key = { FunctionName, Qualifier };
        const live = await getConfig(key);
        checkProgress(key, live, context);
        const created = unchecked.delete(nameOf(key));
        if (live.Status !== "FAILED") {
          return {
            ...key,
            ProvisionedConcurrentExecutions:
              live.RequestedProvisionedConcurrentExecutions,
          };
        }
        if (created) throw failure(key, live);
        // Lambda doesn't try again by itself. The number that it did start
        // differs from the config, so that deploy asks for the rest again.
        return {
          ...key,
          ProvisionedConcurrentExecutions:
            live.AllocatedProvisionedConcurrentExecutions ?? 0,
        };
      }),

    update: (
      key,
      _patch,
      { ProvisionedConcurrentExecutions },
      _state,
      context,
    ) =>
      keepContext(context, async () => {
        const { FunctionName, Qualifier } = key;
        if (!context?.requested) {
          await change(() =>
            lambdaClient().putProvisionedConcurrencyConfig({
              FunctionName,
              Qualifier,
              ProvisionedConcurrentExecutions,
            }),
          );
          throw waiting(progressOf(key), context, { requested: true });
        }
        const live = await getConfig({ FunctionName, Qualifier });
        checkProgress(key, live, context);
        if (live.Status === "FAILED") throw failure(key, live);
      }),

    delete: ({ FunctionName, Qualifier }) =>
      remove(() =>
        lambdaClient().deleteProvisionedConcurrencyConfig({
          FunctionName,
          Qualifier,
        }),
      ),
  });

export type LambdaProvisionedConcurrencyConfigInstance = InstanceType<
  typeof LambdaProvisionedConcurrencyConfig
>;

type Live = GetProvisionedConcurrencyConfigOutput;
type Context = Parameters<typeof waiting>[1];

/**
 * The configs that this process created and hasn't seen finish. A read can't
 * tell otherwise that it follows the create, which has to fail if Lambda did.
 */
const unchecked = new Set<string>();

const nameOf = (key: LambdaProvisionedConcurrencyConfigKey) =>
  `${key.FunctionName}:${key.Qualifier}`;

const progressOf = (key: LambdaProvisionedConcurrencyConfigKey) =>
  `the provisioned concurrency of ${nameOf(key)}`;

const getConfig = ({
  FunctionName,
  Qualifier,
}: LambdaProvisionedConcurrencyConfigKey): Promise<Live> =>
  readOrMissing("LambdaProvisionedConcurrencyConfig", () =>
    lambdaClient().getProvisionedConcurrencyConfig({ FunctionName, Qualifier }),
  );

function checkProgress(
  key: LambdaProvisionedConcurrencyConfigKey,
  live: Live,
  context: Context,
): void {
  if (live.Status === "IN_PROGRESS") throw waiting(progressOf(key), context);
}

const failure = (key: LambdaProvisionedConcurrencyConfigKey, live: Live) =>
  new Error(
    `Lambda couldn't start the provisioned concurrency of ${nameOf(key)}: ${live.StatusReason || "it gave no reason"}. Fix the cause or ask for less, then deploy again.`,
  );
