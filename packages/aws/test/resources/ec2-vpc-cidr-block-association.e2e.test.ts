import { EC2VpcCidrBlockAssociation } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { useVpcSlot } from "../ec2";
import {
  amazonExample,
  example,
} from "./ec2-vpc-cidr-block-association.example";

useVpcSlot();

describeE2e("EC2VpcCidrBlockAssociation", () => {
  testLifecycle(EC2VpcCidrBlockAssociation, runPrefix, example);
});

describeE2e("EC2VpcCidrBlockAssociation with a range from Amazon", () => {
  testLifecycle(EC2VpcCidrBlockAssociation, runPrefix, amazonExample);
});
