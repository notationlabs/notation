import { EC2DhcpOptionsAssociation } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { useVpcSlot } from "../ec2";
import { example } from "./ec2-dhcp-options-association.example";

describeE2e("EC2DhcpOptionsAssociation", () => {
  useVpcSlot();
  testLifecycle(EC2DhcpOptionsAssociation, runPrefix, example);
});
