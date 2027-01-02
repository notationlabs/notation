import { AutoScalingGroup } from "src/resources/auto-scaling";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./auto-scaling-group.example";

describeE2e("AutoScalingGroup", () => {
  testLifecycle(AutoScalingGroup, runPrefix, example);
});
