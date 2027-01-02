import { EC2Subnet } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { useVpcSlot } from "../ec2";
import { example } from "./ec2-subnet.example";

describeE2e("EC2Subnet", () => {
  useVpcSlot();
  testLifecycle(EC2Subnet, runPrefix, example);
});
