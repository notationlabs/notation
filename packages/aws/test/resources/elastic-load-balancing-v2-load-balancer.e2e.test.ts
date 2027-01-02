/** @module-tag cost */
import { ElasticLoadBalancingV2LoadBalancer } from "src/resources/elastic-load-balancing-v2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./elastic-load-balancing-v2-load-balancer.example";

describeE2e("ElasticLoadBalancingV2LoadBalancer", () => {
  testLifecycle(ElasticLoadBalancingV2LoadBalancer, runPrefix, example);
});
