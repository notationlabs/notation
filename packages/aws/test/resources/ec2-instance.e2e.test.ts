/** @module-tag cost */
import { EC2Instance } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./ec2-instance.example";

describeE2e("EC2Instance", () => {
  testLifecycle(EC2Instance, runPrefix, example);
});
