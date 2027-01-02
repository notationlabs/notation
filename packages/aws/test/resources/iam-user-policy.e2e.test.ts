import { IAMUserPolicy } from "src/resources/iam";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./iam-user-policy.example";

describeE2e("IAMUserPolicy", () => {
  testLifecycle(IAMUserPolicy, runPrefix, example);
});
