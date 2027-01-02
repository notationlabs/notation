import { IAMGroupPolicy } from "src/resources/iam";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./iam-group-policy.example";

describeE2e("IAMGroupPolicy", () => {
  testLifecycle(IAMGroupPolicy, runPrefix, example);
});
