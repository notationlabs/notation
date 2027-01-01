import { EC2RouteTable } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { useVpcSlot } from "../ec2";
import { example } from "./ec2-route-table.example";

describeE2e("EC2RouteTable", () => {
  useVpcSlot();
  testLifecycle(EC2RouteTable, runPrefix, example);
});
