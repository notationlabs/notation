import { IAMInstanceProfile } from "src/resources/iam";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./iam-instance-profile.example";

describeE2e("IAMInstanceProfile", () => {
  testLifecycle(IAMInstanceProfile, runPrefix, example);
});
