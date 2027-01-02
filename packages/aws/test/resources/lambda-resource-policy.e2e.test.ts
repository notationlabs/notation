import { LambdaResourcePolicy } from "src/resources/lambda";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./lambda-resource-policy.example";

describeE2e("LambdaResourcePolicy", () => {
  testLifecycle(LambdaResourcePolicy, runPrefix, example);
});
