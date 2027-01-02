import { StepFunctionsStateMachine } from "src/resources/sfn";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./step-functions-state-machine.example";

describeE2e("StepFunctionsStateMachine", () => {
  testLifecycle(StepFunctionsStateMachine, runPrefix, example);
});
