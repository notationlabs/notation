import { WAFV2WebACL } from "src/resources/wafv2";
import { internalBalancer } from "../balancer";

export function example(prefix: string) {
  const acl = (id: string) =>
    new WAFV2WebACL(id, {
      config: {
        Name: `${prefix}-${id}`,
        Scope: "REGIONAL",
        DefaultAction: { Allow: {} },
        VisibilityConfig: {
          SampledRequestsEnabled: false,
          CloudWatchMetricsEnabled: false,
          MetricName: prefix,
        },
      },
    });
  const one = acl("one");
  const two = acl("two");
  const balancer = internalBalancer(prefix);
  const ResourceArn = balancer.outputRef("LoadBalancerArn");
  return {
    dependencies: { one, two, balancer },
    config: { ResourceArn, WebACLArn: one.outputRef("ARN") },
    changed: { ResourceArn, WebACLArn: two.outputRef("ARN") },
    approveLoss: true,
    timeout: 300,
  };
}
