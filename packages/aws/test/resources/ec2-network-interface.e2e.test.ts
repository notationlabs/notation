import { EC2NetworkInterface } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { useVpcSlot } from "../ec2";
import { example, ipv6Example } from "./ec2-network-interface.example";

useVpcSlot();

describeE2e("EC2NetworkInterface", () => {
  testLifecycle(EC2NetworkInterface, runPrefix, example);
});

describeE2e("EC2NetworkInterface with IPv6", () => {
  testLifecycle(EC2NetworkInterface, runPrefix, ipv6Example);
});
