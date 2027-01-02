import { EC2VpcEndpoint } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./ec2-vpc-endpoint.example";

describeE2e("EC2VpcEndpoint", () => {
  testLifecycle(EC2VpcEndpoint, runPrefix, example);
});
