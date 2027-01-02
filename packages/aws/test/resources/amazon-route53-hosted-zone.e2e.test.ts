import { describe } from "vitest";
import { AmazonRoute53HostedZone } from "src/resources/route53";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { useVpcSlot } from "../ec2";
import { example, privateExample } from "./amazon-route53-hosted-zone.example";

describeE2e("AmazonRoute53HostedZone", () => {
  testLifecycle(AmazonRoute53HostedZone, runPrefix, example);

  describe("private", () => {
    useVpcSlot();
    testLifecycle(AmazonRoute53HostedZone, runPrefix, privateExample);
  });
});
