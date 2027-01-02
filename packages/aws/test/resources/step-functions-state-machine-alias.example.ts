import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import {
  StepFunctionsStateMachine,
  StepFunctionsStateMachineVersion,
} from "src/resources/sfn";
import { stepFunctionsClient } from "src/resources/sfn/client";
import { getStateMachine } from "src/resources/sfn/shared";
import { example as stateMachine } from "./step-functions-state-machine.example";

// An app has one revision of a state machine at a time, and a revision has one
// version. This publishes another revision, and then restores the one before.
const TestOtherVersion = resource<{
  Key: { Arn: string };
  CreateParams: { FirstVersionArn: string };
  UpdateParams: {};
  ReadResult: {};
}>({
  type: "aws/sfn/TestOtherVersion",
  provider: "@notation/aws/resources/sfn",
  deletes: false,
  blocksDeleteOf: [StepFunctionsStateMachine.type],
})
  .defineSchema({
    Arn: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    FirstVersionArn: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async ({ FirstVersionArn }) => {
      const stepFunctions = stepFunctionsClient();
      const stateMachineArn = FirstVersionArn.replace(/:\d+$/, "");
      const { definition } = await getStateMachine(stateMachineArn, "ALL_DATA");
      const other = {
        StartAt: "Other",
        States: { Other: { Type: "Succeed" } },
      };
      const { stateMachineVersionArn } = await stepFunctions.updateStateMachine(
        {
          stateMachineArn,
          definition: JSON.stringify(other),
          publish: true,
        },
      );
      await stepFunctions.updateStateMachine({ stateMachineArn, definition });
      return { Arn: stateMachineVersionArn! };
    },
    read: async ({ Arn }) => {
      const { status } = await getStateMachine(Arn);
      if (status === "DELETING") throw new ResourceNotFoundError("Deleting");
      return { Arn };
    },
    delete: async ({ Arn }) => {
      await stepFunctionsClient().deleteStateMachineVersion({
        stateMachineVersionArn: Arn,
      });
    },
  });

/** Nothing starts the alias, so it has no executions. */
export function example(prefix: string) {
  const { dependencies, config } = stateMachine(prefix);
  const machine = new StepFunctionsStateMachine("machine", { config });
  const first = new StepFunctionsStateMachineVersion("first", {
    config: { StateMachineArn: machine.outputRef("StateMachineArn") },
  });
  const firstArn = first.outputRef("StateMachineVersionArn");
  const other = new TestOtherVersion("other", {
    config: { FirstVersionArn: firstArn },
  });
  const routes = (weight: number) => [
    { stateMachineVersionArn: firstArn, weight },
    { stateMachineVersionArn: other.outputRef("Arn"), weight: 100 - weight },
  ];
  return {
    dependencies: { ...dependencies, machine, first, other },
    config: {
      Name: "live",
      RoutingConfiguration: [{ stateMachineVersionArn: firstArn, weight: 100 }],
      Description: "one",
    },
    // Without the description, which the update then has to clear.
    changed: { Name: "live", RoutingConfiguration: routes(90) },
    drift: {
      Name: "live",
      RoutingConfiguration: routes(50),
      Description: "outside",
    },
  };
}
