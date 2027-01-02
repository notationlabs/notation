import { IAMPolicy } from "src/resources/iam";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./iam-policy.example";

describeE2e("IAMPolicy", () => {
  testLifecycle(IAMPolicy, runPrefix, example);
});
