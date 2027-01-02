import { EC2ManagedPrefixList } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./ec2-managed-prefix-list.example";

describeE2e("EC2ManagedPrefixList", () => {
  testLifecycle(EC2ManagedPrefixList, runPrefix, example);
});
