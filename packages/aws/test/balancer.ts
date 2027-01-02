import {
  ElasticLoadBalancingV2Listener,
  ElasticLoadBalancingV2LoadBalancer,
  ElasticLoadBalancingV2TargetGroup,
} from "src/resources/elastic-load-balancing-v2";
import { defaultVpc } from "./default-vpc";

const { VpcId, subnetIds } = await defaultVpc();

/** Declares an internal load balancer, which AWS bills by the hour. */
export const internalBalancer = (prefix: string) =>
  new ElasticLoadBalancingV2LoadBalancer("balancer", {
    config: {
      LoadBalancerName: prefix,
      Scheme: "internal",
      Subnets: subnetIds.slice(0, 2),
      Tags: { Name: prefix },
    },
  });

/** Declares a target group without targets. */
export const emptyTargetGroup = (prefix: string) =>
  new ElasticLoadBalancingV2TargetGroup("target", {
    config: {
      TargetGroupName: prefix,
      TargetType: "ip",
      Protocol: "HTTP",
      Port: 8080,
      VpcId,
      Tags: { Name: prefix },
    },
  });

/** Declares a listener that answers each request with the status 404. */
export const httpListener = (
  balancer: InstanceType<typeof ElasticLoadBalancingV2LoadBalancer>,
) =>
  new ElasticLoadBalancingV2Listener("listener", {
    config: {
      LoadBalancerArn: balancer.outputRef("LoadBalancerArn"),
      Protocol: "HTTP",
      Port: 80,
      DefaultActions: [
        { Type: "fixed-response", FixedResponseConfig: { StatusCode: "404" } },
      ],
    },
  });
