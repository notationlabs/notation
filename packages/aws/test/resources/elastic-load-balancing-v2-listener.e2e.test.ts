/** @module-tag cost */
import { ElasticLoadBalancingV2Listener } from "src/resources/elastic-load-balancing-v2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./elastic-load-balancing-v2-listener.example";

describeE2e("ElasticLoadBalancingV2Listener", () => {
  testLifecycle(ElasticLoadBalancingV2Listener, runPrefix, example);
});
