/** @module-tag cost */
import { EC2SecurityGroup } from "src/resources/ec2";
import { ElasticLoadBalancingV2LoadBalancer } from "src/resources/elastic-load-balancing-v2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { defaultVpc } from "../default-vpc";
import { describeE2e, runPrefix } from "../e2e";

const { VpcId, subnetIds } = await defaultVpc();

describeE2e("ElasticLoadBalancingV2LoadBalancer of the type network", () => {
  testLifecycle(ElasticLoadBalancingV2LoadBalancer, runPrefix, (prefix) => {
    const group = new EC2SecurityGroup("group", {
      config: {
        VpcId,
        Description: "A Notation test",
        Tags: { Name: prefix },
      },
    });
    const fixed = {
      LoadBalancerName: prefix,
      Type: "network" as const,
      Scheme: "internal" as const,
      SecurityGroups: [group.outputRef("GroupId")],
      Tags: { Name: prefix },
    };
    const crossZone = (enabled: string) => ({
      "load_balancing.cross_zone.enabled": enabled,
    });
    return {
      dependencies: { group },
      config: {
        ...fixed,
        Subnets: subnetIds.slice(0, 1),
        Attributes: crossZone("false"),
      },
      changed: {
        ...fixed,
        Subnets: subnetIds.slice(0, 2),
        Attributes: crossZone("true"),
      },
      timeout: 600,
    };
  });
});
