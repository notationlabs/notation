import { IAMGroup } from "src/resources/iam";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./iam-group.example";

describeE2e("IAMGroup", () => {
  testLifecycle(IAMGroup, runPrefix, example);
});
