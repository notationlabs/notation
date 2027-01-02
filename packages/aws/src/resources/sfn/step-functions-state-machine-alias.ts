// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeStateMachineAliasOutput } from "@notation/blueprints-aws-sfn";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { stepFunctionsClient } from "./client";
import { unlessMissing } from "./shared";
import { StepFunctionsStateMachine } from "./step-functions-state-machine";

type Route = { stateMachineVersionArn: string; weight: number };

export type StepFunctionsStateMachineAliasUpdateParams = {
  RoutingConfiguration: Route[];
  Description?: string;
};

export type StepFunctionsStateMachineAliasSchema = {
  Key: { StateMachineAliasArn: string };
  CreateParams: StepFunctionsStateMachineAliasUpdateParams & { Name: string };
  UpdateParams: StepFunctionsStateMachineAliasUpdateParams;
  ReadResult: {};
};

const stepFunctionsStateMachineAlias =
  resource<StepFunctionsStateMachineAliasSchema>({
    type: "aws/sfn/StepFunctionsStateMachineAlias",
    provider: "@notation/aws/resources/sfn",
    deletes: false,
    // AWS deletes the aliases with the state machine.
    blocksDeleteOf: [StepFunctionsStateMachine.type],
    // The blueprint says that a read can return the previous settings, but not
    // for how long. This is the lag that Topic allows for.
    readLag: 60,
  });

const VERSION_ARN =
  /^(arn:[^:]+:states:[^:]+:\d{12}:stateMachine:[^:/]+):[1-9]\d*$/;

const stepFunctionsStateMachineAliasSchema =
  stepFunctionsStateMachineAlias.defineSchema({
    /** The ARN of the state machine, a colon and the name of the alias. */
    StateMachineAliasArn: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^(?=.*[A-Za-z_.-])[A-Za-z0-9_.-]{1,80}$/,
          "Expected 1 to 80 letters, digits and _ . - but not only digits",
        ),
      ),
    },
    /** One or two versions of the same state machine. */
    RoutingConfiguration: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.array(
          v.strictObject({
            stateMachineVersionArn: v.pipe(
              v.string(),
              v.regex(
                VERSION_ARN,
                "Expected the ARN of a version of a state machine",
              ),
            ),
            weight: v.pipe(
              v.number(),
              v.integer(),
              v.minValue(0),
              v.maxValue(100),
            ),
          }),
        ),
        v.minLength(1, "Expected one or two versions"),
        v.maxLength(2, "Expected one or two versions"),
        v.check(
          (routes) =>
            routes.reduce((sum, route) => sum + route.weight, 0) === 100,
          "Expected weights that add up to 100",
        ),
      ),
    },
    Description: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.string(), v.maxLength(256)),
      default: "",
    },
  } as const);

/**
 * A name that starts one version of a state machine, or splits the starts
 * between two. Create fails when the state machine has an alias with the name,
 * and deploy doesn't take it over. Delete succeeds when the alias is already
 * gone.
 *
 * Follows the blueprint `aws/sfn/state-machine-alias` at version 1.1.1.
 */
export const StepFunctionsStateMachineAlias =
  stepFunctionsStateMachineAliasSchema.defineOperations({
    // CreateStateMachineAlias returns an existing alias when the request
    // matches it, so create checks for one first. The versions name the state
    // machine, and AWS refuses versions of two state machines. The error is a
    // plain one, because deploy takes over a resource reported as existing.
    create: async ({ Name, RoutingConfiguration, Description }) => {
      const version = RoutingConfiguration[0]!.stateMachineVersionArn;
      const stateMachineArn = VERSION_ARN.exec(version)?.[1];
      if (!stateMachineArn) {
        throw new Error(`${version} isn't the ARN of a version`);
      }
      if (await unlessMissing(getAlias(`${stateMachineArn}:${Name}`))) {
        throw new Error(existsMessage(Name));
      }
      const stepFunctions = stepFunctionsClient();
      let alias;
      try {
        alias = await stepFunctions.createStateMachineAlias({
          name: Name,
          description: Description,
          routingConfiguration: RoutingConfiguration,
        });
      } catch (error) {
        const known = matchError(error, stepFunctions.createStateMachineAlias);
        if (known?.kind === "already exists") {
          throw new Error(existsMessage(Name), { cause: error });
        }
        throw mapToStandardCreateError(error, { known });
      }
      if (!alias.stateMachineAliasArn) {
        throw new Error(
          "Create did not return the ARN of the alias. Check Step Functions before retrying.",
        );
      }
      return { StateMachineAliasArn: alias.stateMachineAliasArn };
    },

    // Name is left out, because a difference in it would replace the alias.
    // AWS can't change it.
    read: async ({ StateMachineAliasArn }, _context, params) => {
      const output = await getAlias(StateMachineAliasArn);
      return {
        StateMachineAliasArn,
        RoutingConfiguration: inOrderOf(
          params?.RoutingConfiguration,
          output.routingConfiguration,
        ),
        Description: output.description ?? "",
      };
    },

    update: async ({ StateMachineAliasArn }, _patch, params) => {
      try {
        await stepFunctionsClient().updateStateMachineAlias({
          stateMachineAliasArn: StateMachineAliasArn,
          routingConfiguration: params.RoutingConfiguration,
          // An empty description clears the one before.
          description: params.Description ?? "",
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    // DeleteStateMachineAlias succeeds when the alias is already gone.
    delete: async ({ StateMachineAliasArn }) => {
      try {
        await stepFunctionsClient().deleteStateMachineAlias({
          stateMachineAliasArn: StateMachineAliasArn,
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this StepFunctionsStateMachineAlias would break the callers that start the workflow with it. To change the name, declare a second alias with its own ID, move the callers to it, and then remove this one."
        : undefined,
  });

export type StepFunctionsStateMachineAliasInstance = InstanceType<
  typeof StepFunctionsStateMachineAlias
>;

const existsMessage = (name: string) =>
  `The state machine already has an alias named ${name}, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the alias. Check it in Step Functions. Delete it and deploy again only if it is yours and nothing starts executions with it.`;

/**
 * Returns the routes in the order that config has them. The blueprint doesn't
 * say that AWS keeps the order, which has no meaning.
 */
function inOrderOf(wanted: Route[] | undefined, routes: Route[]): Route[] {
  const position = (route: Route) =>
    wanted?.findIndex(
      (other) => other.stateMachineVersionArn === route.stateMachineVersionArn,
    ) ?? 0;
  return routes
    .map(({ stateMachineVersionArn, weight }) => ({
      stateMachineVersionArn,
      weight,
    }))
    .sort((a, b) => position(a) - position(b));
}

async function getAlias(
  stateMachineAliasArn: string,
): Promise<DescribeStateMachineAliasOutput> {
  const stepFunctions = stepFunctionsClient();
  try {
    return await stepFunctions.describeStateMachineAlias({
      stateMachineAliasArn,
    });
  } catch (error) {
    const known = matchError(error, stepFunctions.describeStateMachineAlias);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError(
        "StepFunctionsStateMachineAlias was not found",
        { cause: error },
      );
    }
    throw mapToStandardError(error, { known });
  }
}
