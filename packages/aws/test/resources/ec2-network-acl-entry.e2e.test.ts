import { EC2NetworkAclEntry } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { useVpcSlot } from "../ec2";
import { example } from "./ec2-network-acl-entry.example";

describeE2e("EC2NetworkAclEntry", () => {
  useVpcSlot();
  testLifecycle(EC2NetworkAclEntry, runPrefix, example);
});
