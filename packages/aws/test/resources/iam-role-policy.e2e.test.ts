import { IAMRolePolicy } from "src/resources/iam";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./iam-role-policy.example";

describeE2e("IAMRolePolicy", () => {
  testLifecycle(IAMRolePolicy, runPrefix, example);
});
