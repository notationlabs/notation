// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { stepFunctionsClient } from "./client";
import { getStateMachine } from "./shared";
import { StepFunctionsStateMachine } from "./step-functions-state-machine";

export type StepFunctionsStateMachineVersionSchema = {
  Key: { StateMachineVersionArn: string };
  CreateParams: { StateMachineArn: string; Description?: string };
  UpdateParams: {};
  ReadResult: {};
};

const stepFunctionsStateMachineVersion =
  resource<StepFunctionsStateMachineVersionSchema>({
    type: "aws/sfn/StepFunctionsStateMachineVersion",
    provider: "@notation/aws/resources/sfn",
    deletes: "the published copy of the workflow",
    // AWS deletes the versions with the state machine.
    blocksDeleteOf: [StepFunctionsStateMachine.type],
  });

const stepFunctionsStateMachineVersionSchema =
  stepFunctionsStateMachineVersion.defineSchema({
    /** The ARN of the state machine, a colon and the number of the version. */
    StateMachineVersionArn: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    StateMachineArn: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^arn:[^:]+:states:[^:]+:\d{12}:stateMachine:[^:/]+$/,
          "Expected the ARN of a state machine, without a version or an alias",
        ),
      ),
    },
    Description: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.pipe(v.string(), v.maxLength(256)),
    },
  } as const);

// The versions that this process published. Two resources that publish the
// same revision at once get the same version, which only one of them can own.
const published = new Set<string>();

/**
 * A published copy of a state machine that never changes. Create publishes the
 * revision that the state machine has at that moment, and fails if that
 * revision has a version already. Delete succeeds when the version is already
 * gone.
 *
 * Follows the blueprint `aws/sfn/state-machine-version` at version 1.1.0.
 */
export const StepFunctionsStateMachineVersion =
  stepFunctionsStateMachineVersionSchema.defineOperations({
    // For a revision that has a version, PublishStateMachineVersion changes
    // nothing and returns that version. Create compares the result with the
    // versions from before, so that deploy doesn't take it over.
    create: async ({ StateMachineArn, Description }) => {
      const before = await versionArns(StateMachineArn);
      const stepFunctions = stepFunctionsClient();
      let version;
      try {
        version = await stepFunctions.publishStateMachineVersion({
          stateMachineArn: StateMachineArn,
          description: Description,
        });
      } catch (error) {
        const known = matchError(
          error,
          stepFunctions.publishStateMachineVersion,
        );
        throw mapToStandardCreateError(error, { known });
      }
      const { stateMachineVersionArn, creationDate } = version;
      if (!stateMachineVersionArn) {
        throw new Error(
          "Publish did not return the ARN of the version. Check Step Functions before retrying.",
        );
      }
      // A state machine that is made again starts at version 1 again.
      const identity = `${stateMachineVersionArn} ${creationDate.toISOString()}`;
      if (before.has(stateMachineVersionArn) || published.has(identity)) {
        throw new Error(
          `The current revision of the state machine is already published as ${stateMachineVersionArn}, and Notation can't confirm that this resource published it. Change the state machine before you publish another version. If an earlier deploy was interrupted, it may have made the version. Delete it and deploy again only if it is yours.`,
        );
      }
      published.add(identity);
      return { StateMachineVersionArn: stateMachineVersionArn };
    },

    // The params are left out, because a difference in them would replace the
    // version. AWS can't change them.
    read: async ({ StateMachineVersionArn }) => {
      const { status } = await getStateMachine(StateMachineVersionArn);
      if (status === "DELETING") {
        throw new ResourceNotFoundError(
          "StepFunctionsStateMachineVersion is being deleted",
        );
      }
      return { StateMachineVersionArn };
    },

    delete: async ({ StateMachineVersionArn }) => {
      const stepFunctions = stepFunctionsClient();
      try {
        await stepFunctions.deleteStateMachineVersion({
          stateMachineVersionArn: StateMachineVersionArn,
        });
      } catch (error) {
        const known = matchError(
          error,
          stepFunctions.deleteStateMachineVersion,
        );
        if (known?.kind === "refused") {
          throw new ResourceDeletionRefusedError(
            `${(error as Error).message} Remove the version from the routes of each alias first, also a route with the weight 0.`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this StepFunctionsStateMachineVersion would delete the published copy, and publish the workflow that the state machine has now. Declare another StepFunctionsStateMachineVersion with a new ID instead."
        : undefined,
  });

export type StepFunctionsStateMachineVersionInstance = InstanceType<
  typeof StepFunctionsStateMachineVersion
>;

/** The ARNs of all versions of a state machine. */
async function versionArns(stateMachineArn: string): Promise<Set<string>> {
  const stepFunctions = stepFunctionsClient();
  const arns = new Set<string>();
  let nextToken: string | undefined;
  do {
    try {
      const page = await stepFunctions.listStateMachineVersions({
        stateMachineArn,
        nextToken,
      });
      for (const version of page.stateMachineVersions) {
        arns.add(version.stateMachineVersionArn);
      }
      nextToken = page.nextToken || undefined;
    } catch (error) {
      const known = matchError(error, stepFunctions.listStateMachineVersions);
      throw mapToStandardError(error, { known });
    }
  } while (nextToken);
  return arns;
}
