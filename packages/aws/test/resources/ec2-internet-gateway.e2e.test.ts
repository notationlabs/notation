import { EC2InternetGateway } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { useVpcSlot } from "../ec2";
import { example } from "./ec2-internet-gateway.example";

describeE2e("EC2InternetGateway", () => {
  useVpcSlot();
  testLifecycle(EC2InternetGateway, runPrefix, example);
});
