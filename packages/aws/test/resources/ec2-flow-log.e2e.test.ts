import { EC2FlowLog } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { useVpcSlot } from "../ec2";
import { example } from "./ec2-flow-log.example";

describeE2e("EC2FlowLog", () => {
  useVpcSlot();
  testLifecycle(EC2FlowLog, runPrefix, example);
});
