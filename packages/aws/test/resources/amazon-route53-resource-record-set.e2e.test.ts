import { AmazonRoute53ResourceRecordSet } from "src/resources/route53";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./amazon-route53-resource-record-set.example";

describeE2e("AmazonRoute53ResourceRecordSet", () => {
  testLifecycle(AmazonRoute53ResourceRecordSet, runPrefix, example);
});
