import { StepFunctionsStateMachine } from "src/resources/sfn";
import { example as stateMachine } from "./step-functions-state-machine.example";

/** Nothing starts the version, so it has no executions. */
export function example(prefix: string) {
  const { dependencies, config } = stateMachine(prefix);
  const machine = new StepFunctionsStateMachine("machine", { config });
  const StateMachineArn = machine.outputRef("StateMachineArn");
  return {
    dependencies: { ...dependencies, machine },
    config: { StateMachineArn, Description: "one" },
    changed: { StateMachineArn, Description: "two" },
    refusesReplace: "Declare another StepFunctionsStateMachineVersion",
  };
}
