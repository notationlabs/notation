import { EC2LaunchTemplate } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./ec2-launch-template.example";

describeE2e("EC2LaunchTemplate", () => {
  testLifecycle(EC2LaunchTemplate, runPrefix, example);
});
