import { LambdaFunctionEventInvokeConfig } from "src/resources/lambda";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./lambda-function-event-invoke-config.example";

describeE2e("LambdaFunctionEventInvokeConfig", () => {
  testLifecycle(LambdaFunctionEventInvokeConfig, runPrefix, example);
});
