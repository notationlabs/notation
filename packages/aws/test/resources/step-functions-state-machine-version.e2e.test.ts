import { StepFunctionsStateMachineVersion } from "src/resources/sfn";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./step-functions-state-machine-version.example";

describeE2e("StepFunctionsStateMachineVersion", () => {
  testLifecycle(StepFunctionsStateMachineVersion, runPrefix, example);
});
