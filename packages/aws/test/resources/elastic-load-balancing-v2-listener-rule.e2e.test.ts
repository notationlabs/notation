/** @module-tag cost */
import { ElasticLoadBalancingV2ListenerRule } from "src/resources/elastic-load-balancing-v2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./elastic-load-balancing-v2-listener-rule.example";

describeE2e("ElasticLoadBalancingV2ListenerRule", () => {
  testLifecycle(ElasticLoadBalancingV2ListenerRule, runPrefix, example);
});
