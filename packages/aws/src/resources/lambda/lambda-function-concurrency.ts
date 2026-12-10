import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { lambdaClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { AwsSchema } from "src/resources/utils/types";
import { LambdaFunction, type LambdaFunctionInstance } from "./lambda";

type LambdaFunctionConcurrencyParams = {
  FunctionName: string;
  ReservedConcurrentExecutions: number;
};

export type LambdaFunctionConcurrencySchema = AwsSchema<{
  Key: Pick<LambdaFunctionConcurrencyParams, "FunctionName">;
  CreateParams: LambdaFunctionConcurrencyParams;
  ReadResult: LambdaFunctionConcurrencyParams;
}>;

export type LambdaFunctionConcurrencyDependencies = {
  lambda: LambdaFunctionInstance;
};

const lambdaFunctionConcurrency = resource<LambdaFunctionConcurrencySchema>({
  type: "aws/lambda/LambdaFunctionConcurrency",
  provider: "@notation/aws/resources",
  // A function replaced under the same name has no reservation, so deploy
  // deletes this resource first and creates it again after the function.
  blocksDeleteOf: [LambdaFunction.type],
});

const lambdaFunctionConcurrencySchema = lambdaFunctionConcurrency.defineSchema({
  FunctionName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
    primaryKey: true,
  },
  ReservedConcurrentExecutions: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.number(), v.integer(), v.minValue(0)),
  },
} as const);

/**
 * The reserved concurrency of a Lambda function: the most instances of the
 * function that run at once, set aside from the account's limit. Deleting it
 * returns the function to the account's unreserved concurrency.
 *
 * Follows the blueprint `aws/lambda/function` at version 1.3.0, whose
 * `Concurrency` field it sets.
 */
export const LambdaFunctionConcurrency = lambdaFunctionConcurrencySchema
  .defineOperations({
    // After a create whose outcome is unknown, the reconciler looks the
    // reservation up with read. A reservation of another value counts as
    // found, and drift detection corrects it on a later deploy.
    create: async (params) => {
      try {
        await lambdaClient().putFunctionConcurrency(params);
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },
    read: async (key) => {
      const lambda = lambdaClient();
      let reserved: number | undefined;
      try {
        ({ ReservedConcurrentExecutions: reserved } =
          await lambda.getFunctionConcurrency(key));
      } catch (error) {
        const known = matchError(error, lambda.getFunctionConcurrency);
        if (known?.kind === "not found") {
          throw new ResourceNotFoundError("Lambda function was not found", {
            cause: error,
          });
        }
        throw mapToStandardError(error, { known });
      }
      // Blueprint issue (b): GetFunctionConcurrency omits the value for a
      // function with no reservation, though the client types it as always
      // present; remove when @notation/blueprints-aws-lambda fixes it.
      if (reserved === undefined) {
        throw new ResourceNotFoundError(
          `Lambda function ${key.FunctionName} has no reserved concurrency`,
        );
      }
      return {
        FunctionName: key.FunctionName,
        ReservedConcurrentExecutions: reserved,
      };
    },
    update: async (key, _patch, params) => {
      try {
        await lambdaClient().putFunctionConcurrency({ ...params, ...key });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },
    // Deleting the reservation of a function that has none succeeds, and a
    // function that is gone has none.
    delete: async (key) => {
      const lambda = lambdaClient();
      try {
        await lambda.deleteFunctionConcurrency(key);
      } catch (error) {
        const known = matchError(error, lambda.deleteFunctionConcurrency);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<LambdaFunctionConcurrencyDependencies>()
  .deriveParams(({ deps }) => ({
    FunctionName: deps.lambda.output.FunctionName,
  }));

export type LambdaFunctionConcurrencyInstance = InstanceType<
  typeof LambdaFunctionConcurrency
>;
