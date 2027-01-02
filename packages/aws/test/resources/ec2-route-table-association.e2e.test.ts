import { EC2RouteTableAssociation } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { useVpcSlot } from "../ec2";
import { example } from "./ec2-route-table-association.example";

describeE2e("EC2RouteTableAssociation", () => {
  useVpcSlot();
  testLifecycle(EC2RouteTableAssociation, runPrefix, example);
});
