import { EC2Route } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { useVpcSlot } from "../ec2";
import { example } from "./ec2-route.example";

describeE2e("EC2Route", () => {
  useVpcSlot();
  testLifecycle(EC2Route, runPrefix, example);
});
