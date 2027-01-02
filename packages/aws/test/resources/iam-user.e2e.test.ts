import { IAMUser } from "src/resources/iam";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./iam-user.example";

describeE2e("IAMUser", () => {
  testLifecycle(IAMUser, runPrefix, example);
});
