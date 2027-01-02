import { AmazonRoute53CidrCollection } from "src/resources/route53";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./amazon-route53-cidr-collection.example";

describeE2e("AmazonRoute53CidrCollection", () => {
  testLifecycle(AmazonRoute53CidrCollection, runPrefix, example);
});
