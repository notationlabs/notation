import { StepFunctionsStateMachineAlias } from "src/resources/sfn";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./step-functions-state-machine-alias.example";

describeE2e("StepFunctionsStateMachineAlias", () => {
  testLifecycle(StepFunctionsStateMachineAlias, runPrefix, example);
});
