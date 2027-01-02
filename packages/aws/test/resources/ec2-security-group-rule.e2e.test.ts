import { EC2SecurityGroupRule } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./ec2-security-group-rule.example";

describeE2e("EC2SecurityGroupRule", () => {
  testLifecycle(EC2SecurityGroupRule, runPrefix, example);
});
