import { StepFunctionsActivity } from "src/resources/sfn";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./step-functions-activity.example";

describeE2e("StepFunctionsActivity", () => {
  testLifecycle(StepFunctionsActivity, runPrefix, example);
});
