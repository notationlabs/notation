import { AmazonRoute53ReusableDelegationSet } from "src/resources/route53";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./amazon-route53-reusable-delegation-set.example";

describeE2e("AmazonRoute53ReusableDelegationSet", () => {
  testLifecycle(AmazonRoute53ReusableDelegationSet, runPrefix, example);
});
